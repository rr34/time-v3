import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { getClockBySlug, getPhotosByGroup, listPublicClockLocations } from "./database.js";
import { describeClockImage } from "./clock-images.js";
import { createClockAdminRouter } from "./clock-admin.js";
import { createClockSceneExportRouter } from "./clock-scenes.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

const allowedOrigins = (process.env.CLIENT_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (allowedOrigins.length === 0) {
  console.error("CLIENT_ORIGINS environment variable not set or empty!");
  process.exit(1);
}

const app = express();
const HOST = process.env.HOST || "127.0.0.1";
const PORT = parseInt(process.env.PORT || "5000", 10);
const AWIM_BASE_URL = process.env.AWIM_BASE_URL || "https://awim.timev3tech.com";
const mediaBaseUrl = process.env.CLOCK_MEDIA_BASE_URL?.trim().replace(/\/+$/u, "");
if (mediaBaseUrl && new URL(mediaBaseUrl).origin !== mediaBaseUrl) {
  throw new Error("CLOCK_MEDIA_BASE_URL must be the origin of the clock image Worker.");
}

// Management is server-to-server. Authenticate before reading an upload body.
app.use("/v1/clock-admin", createClockAdminRouter({
  token: process.env.CLOCK_API_ADMIN_TOKEN, mediaBaseUrl,
}));

// Enable CORS for frontend origin
console.log("Allowed origins: ", allowedOrigins);
const allowedOriginSet = new Set(allowedOrigins);

const isAllowedOrigin = (origin) => {
  // Allow requests with no origin (like mobile apps or curl requests)
  if (!origin) return true;
  if (allowedOriginSet.has(origin)) return true;
  try {
    const { hostname } = new URL(origin);
    if (hostname === "timev3.com" || hostname === "www.timev3.com") return true;
  } catch {
    // If origin is malformed, fall through to deny
  }
  return false;
};

const corsOptions = {
  origin: (origin, callback) => {
    if (isAllowedOrigin(origin)) {
      return callback(null, true);
    }
    return callback(new Error("Not allowed by CORS"));
  },
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
};

app.use(cors(corsOptions));
app.use("/v1/clock-scenes", createClockSceneExportRouter({
  token: process.env.CLOCK_SCENE_EXPORT_TOKEN, mediaBaseUrl,
}));
app.use(express.json({ limit: "100mb" }));

app.get('/clock-directory', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json({ locations: await listPublicClockLocations() });
  } catch (error) {
    console.error('Public clock directory lookup failed:', error);
    res.status(503).json({ error: 'Public clock directory temporarily unavailable' });
  }
});

// Each public clock has its own launcher and navigation scope.
app.get('/clock-app.webmanifest', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const clock = req.query.clock ?? '';
  if (typeof clock !== 'string' || [...clock].length > 100 || /[\u0000-\u001f\u007f]/u.test(clock)) {
    return res.status(400).json({ error: 'Invalid clock slug' });
  }
  const query = new URLSearchParams(clock ? { clock } : {});
  const scope = clock ? `/clock-app/clock-${encodeURIComponent(clock)}/` : '/clock-app/home/';
  let name = 'Time V3';
  if (clock) {
    try {
      const linkedClock = await getClockBySlug(clock);
      if (!linkedClock) return res.status(404).json({ error: 'Clock not found' });
      name = linkedClock.name?.trim() || name;
    } catch (error) {
      console.error('Clock name lookup failed:', error);
      return res.status(503).json({ error: 'Clock name temporarily unavailable' });
    }
  }

  return res.type('application/manifest+json').json({
    id: scope,
    scope,
    start_url: query.size ? `${scope}?${query}` : scope,
    name,
    short_name: name,
    display: 'fullscreen',
    orientation: 'landscape',
    theme_color: '#101010',
    background_color: '#101010',
    icons: [
      ...[192, 512].map(size => ({
        src: `/clock-icon-${size}.png`,
        sizes: `${size}x${size}`,
        type: 'image/png',
        purpose: 'any',
      })),
      {
        src: '/clock-icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  });
});

function parseTagFilters(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100 ||
      value.some((tag) => typeof tag !== "string" || !tag.trim() || [...tag].length > 256)) {
    return null;
  }
  return [...new Set(value)];
}

// POST route to query photos by group_slug or group_id
app.post('/getimageslist/query', async (req, res) => {
  const { group_id: groupIdRaw, group_slug: groupSlugRaw, group_type: groupTypeRaw,
    clock_slug: clockSlugRaw, clock_id: clockIdRaw } = req.body ?? {};
  const groupId = Number(groupIdRaw);
  const groupSlug = typeof groupSlugRaw === "string" ? groupSlugRaw.trim() : "";
  const groupType = typeof groupTypeRaw === "string" && groupTypeRaw.trim()
    ? groupTypeRaw.trim()
    : "clock";
  const clockScoped = clockSlugRaw !== undefined || clockIdRaw !== undefined;
  const clockSlug = typeof clockSlugRaw === "string" ? clockSlugRaw.trim() : "";
  const clockId = Number(clockIdRaw);

  const tagsInclude = parseTagFilters(req.body?.TagsInclude ?? req.body?.tagsinclude);
  const tagsExclude = parseTagFilters(req.body?.TagsExclude ?? req.body?.tagsexclude);
  if (tagsInclude === null || tagsExclude === null) {
    return res.status(400).json({ error: "TagsInclude and TagsExclude must be arrays of tag names" });
  }
  if (!groupSlug && !Number.isFinite(groupId) && !tagsInclude.length && !tagsExclude.length) {
    return res.status(400).json({ error: "A clock group or tag filter is required" });
  }

  if (!["clock", "batch", "glockenspiel"].includes(groupType)) {
    return res.status(400).json({ error: "group_type must be clock, batch, or glockenspiel" });
  }
  if (clockScoped && (groupType !== "glockenspiel" || !groupSlug ||
      (!clockSlug && (!Number.isSafeInteger(clockId) || clockId <= 0)))) {
    return res.status(400).json({ error: "A named glockenspiel and a clock slug or ID are required." });
  }

  try {
    const photos = await getPhotosByGroup({
      groupId: Number.isFinite(groupId) ? groupId : null,
      groupSlug: groupSlug || null,
      groupType,
      clockSlug,
      clockId: clockScoped && !clockSlug ? clockId : null,
      tagsInclude,
      tagsExclude,
    });

    // Older clients expect labels as map keys. The clock requests stable IDs.
    const keyByPhotoId = req.body?.key_by === "photo_id";
    const formatted = Object.create(null);
    for (const photo of photos) {
      const { photo_id: photoId, Basename, awimTag, locationName, locationLatitude, locationLongitude } = photo;
      if (awimTag == null) {
        console.warn(`Skipping ${Basename}: awimTag is null/undefined`);
        continue;
      }

      let parsedAwimTag = awimTag;
      if (typeof awimTag === "string") {
        try {
          parsedAwimTag = JSON.parse(awimTag);
        } catch (err) {
          console.warn(`Skipping ${Basename}: invalid awimTag JSON`, err);
          continue;
        }
      }

      const key = keyByPhotoId ? String(photoId) : Basename;
      if (!key) continue;
      formatted[key] = {
        photoId,
        basename: Basename,
        awimTag: parsedAwimTag,
        townSquare: locationName || locationLatitude != null || locationLongitude != null
          ? { name: locationName?.trim() || null, latitude: locationLatitude, longitude: locationLongitude }
          : null,
        ...describeClockImage(photo, mediaBaseUrl),
      };
    }

    res.json(clockScoped ? { images: formatted } : formatted);

  } catch (err) {
    console.error("DB query error:", err);
    res.status(500).send('DB query failed');
  }
});

const allowedAwimEndpoints = new Set(["getevents", "celestialinphotos", "glockenspiel"]);
app.post("/awim/:endpoint", async (req, res) => {
  const { endpoint } = req.params;
  if (!allowedAwimEndpoints.has(endpoint)) {
    return res.status(404).json({ error: "Unknown awim endpoint" });
  }

  try {
    const upstreamRes = await fetch(`${AWIM_BASE_URL}/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body ?? {}),
    });

    const contentType = upstreamRes.headers.get("content-type") || "application/json";
    const bodyText = await upstreamRes.text();

    if (!upstreamRes.ok) {
      const maxLen = 4000;
      const upstreamBody =
        bodyText.length > maxLen ? `${bodyText.slice(0, maxLen)}…[truncated]` : bodyText;
      return res.status(upstreamRes.status).json({
        error: "AWIM upstream error",
        upstreamStatus: upstreamRes.status,
        upstreamBody,
      });
    }

    res.status(upstreamRes.status);
    res.setHeader("Content-Type", contentType);
    res.send(bodyText);
  } catch (err) {
    console.error(`AWIM proxy error for ${endpoint}:`, err);
    res.status(502).json({ error: "AWIM proxy failed" });
  }
});

// Make payload errors visible instead of generic 502s
app.use((err, req, res, next) => {
  if (!err) return next();
  const origin = req.headers.origin || "-";
  console.error("[error]", err.name, err.message, "origin=", origin, "path=", req.originalUrl);
  if (err.type === "entity.too.large" || err.name === "PayloadTooLargeError") {
    return res.status(413).json({ error: "Payload too large", origin, path: req.originalUrl });
  }
  res.status(500).json({ error: "Server error", origin, path: req.originalUrl });
});


// Start server
app.listen(PORT, HOST, () => {
  console.log(`🚀 Server is running on http://${HOST}:${PORT}`);
});
