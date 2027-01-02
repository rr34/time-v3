import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import express from "express";
import { getClockScene, getClockSceneSource, listClockScenes, saveClockScene } from "./database.js";
import { describeClockImage } from "./clock-images.js";

const composition = { width: 1080, height: 1350, fps: 30, dissolveFrames: 9 };
const sunEventKinds = ["sunrise", "high noon", "sunset", "midnight"];
const legacyTokenPattern = /^[A-Za-z0-9]{48,128}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const clockSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const photoAssets = new URL("../client/src/assets/", import.meta.url);
const stylesFile = new URL("../client/src/components/ClockStrings.css", import.meta.url);

// Limit saved SVGs to the elements and attributes drawn by ClockScreenSmooth.
const svgAttributes = new Map(Object.entries({
  rect: ["x", "y", "width", "height", "fill"],
  g: ["transform", "aria-label", "pointer-events", "color", "fill", "font-size"],
  path: ["id", "d", "fill", "stroke", "transform"],
  circle: ["r", "fill", "stroke"],
  line: ["x1", "y1", "x2", "y2", "stroke", "stroke-width", "stroke-linecap"],
  text: ["x", "y", "class", "fill", "font-size", "text-anchor", "dominant-baseline", "transform",
    "stroke", "stroke-width", "stroke-linejoin", "paint-order"],
  animate: ["attributeName", "values", "dur", "repeatCount", "calcMode", "begin"],
  animateMotion: ["dur", "repeatCount", "rotate"],
  mpath: ["href"],
}));
const escapeXml = (value) => value.replace(/[&<>"']/gu, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
}[c]));

function svgNode({ tag, attributes, children, text } = {}, depth = 0) {
  const allowed = svgAttributes.get(tag);
  if (!allowed || depth > 6 || !Array.isArray(attributes) || !Array.isArray(children)
    || typeof text !== "string" || text.length > 256 || (tag !== "text" && text)) {
    throw new Error("Invalid sky element.");
  }
  const names = new Set();
  const attrs = attributes.map(([name, value]) => {
    if (!allowed.includes(name) || names.has(name) || typeof value !== "string" || value.length > 20000
      || /[\u0000-\u001f\u007f]/u.test(value)
      || ((name === "id" || name === "href") && !(name === "id" ? /^motionPath-\d+$/u : /^#motionPath-\d+$/u).test(value))
      || (name === "attributeName" && !["fill", "opacity"].includes(value))
      || (["color", "fill", "stroke", "values"].includes(name) && !/^[a-z#0-9., ();%-]*$/iu.test(value))
      || /url\s*\(/iu.test(value)) {
      throw new Error("Invalid sky attribute.");
    }
    names.add(name);
    return ` ${name}="${escapeXml(value)}"`;
  }).join("");
  return `<${tag}${attrs}>${escapeXml(text)}${children.map((child) => svgNode(child, depth + 1)).join("")}</${tag}>`;
}

const validId = (value) => Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
const isIsoTimestamp = (value) => typeof value === "string" && value.length === 24
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export function parseClockScene(body) {
  const { requestId, clock, groupId, photoId, imageUrl, width, height, imageOpacity,
    skyElements, durationSeconds, moments, industrialMomentUtc, location, sunTimes, clockStringsText } = body ?? {};
  if (typeof requestId !== "string" || !uuidPattern.test(requestId)
    || (clock != null ? typeof clock !== "string" || clock.length > 100 || !clockSlugPattern.test(clock) : !validId(groupId))
    || !validId(photoId) || typeof imageUrl !== "string"
    || !validId(width) || width > 50000 || !validId(height) || height > 50000
    || !Number.isFinite(imageOpacity) || imageOpacity < 0 || imageOpacity > 1
    || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 3600
    || !Array.isArray(moments) || moments.length < 2
    || !moments.every((moment, i) => isIsoTimestamp(moment) && (i === 0 || moment > moments[i - 1]))
    || !Array.isArray(skyElements) || skyElements[0]?.tag !== "rect"
    || skyElements[0]?.children?.[0]?.attributes?.find(([name]) => name === "dur")?.[1] !== `${durationSeconds}s`
    || typeof location !== "string" || !location.trim() || location.length > 256
    || (clockStringsText !== undefined && (typeof clockStringsText !== "string" || !clockStringsText.trim() || clockStringsText.length > 8000))
    || !Array.isArray(sunTimes) || sunTimes.length < 5 || sunTimes.length > 32
    || !sunTimes.every((time, i) => isIsoTimestamp(time) && (i === 0 || time > sunTimes[i - 1]))) {
    throw new Error("A photo, its sky sweep, and matching Sun clock strings are required.");
  }
  // Older clock pages only sent the centered, 21-sample one-hour sweep.
  const legacy = industrialMomentUtc === undefined && moments.length === 21
    && moments.every((moment, i) => Date.parse(moment) - Date.parse(moments[0]) === i * 180000);
  const clockMoment = legacy ? moments[10] : industrialMomentUtc;
  if (!isIsoTimestamp(clockMoment) || sunTimes[0] > clockMoment || sunTimes.at(-1) <= clockMoment) {
    throw new Error("Sun events must cover the industrial moment.");
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet" font-family="Inter, system-ui, Avenir, Helvetica, Arial, sans-serif">${skyElements.map((node) => svgNode(node)).join("")}</svg>`;
  return {
    requestId, clock, groupId, photoId, imageUrl, industrialMomentUtc: clockMoment, schemaVersion: legacy ? 1 : 2,
    sky: { svg, durationSeconds, moments },
    photo: { width, height, imageOpacity },
    clockStrings: {
      location: location.trim(),
      ...(clockStringsText !== undefined && { text: clockStringsText }),
      locale: "en-GB",
      timeZone: "US/Eastern",
      dateFormat: { weekday: "long", day: "numeric", month: "long", year: "numeric" },
      sunEvents: sunTimes.map((atUtc, index) => ({ kind: sunEventKinds[index % 4], atUtc })),
    },
  };
}

async function clockStringStyles() {
  const [css, font] = await Promise.all([
    readFile(stylesFile, "utf8"),
    readFile(new URL("barlow-semi-condensed-semibold.woff2", photoAssets)),
  ]);
  return css.replace("../assets/barlow-semi-condensed-semibold.woff2", `data:font/woff2;base64,${font.toString("base64")}`);
}

const route = (handler) => (req, res, next) => handler(req, res).catch(next);

export function createClockSceneExportRouter({ token, mediaBaseUrl }) {
  const router = express.Router();
  const credentials = [];
  if (typeof token === "string" && [...token.trim()].length >= 16) {
    const bytes = Buffer.from(token);
    credentials.push(Buffer.from(`passphrase.${bytes.toString("base64url")}`));
    if (legacyTokenPattern.test(token)) credentials.push(bytes);
  }

  function authorize(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (!credentials.length) return res.status(503).json({ error: "Scene export is disabled." });
    const provided = Buffer.from(/^Bearer (.+)$/iu.exec(req.get("Authorization") ?? "")?.[1] ?? "");
    if (!credentials.some((credential) => provided.length === credential.length && timingSafeEqual(provided, credential))) {
      return res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Scene export key required." });
    }
    next();
  }

  router.post("/", authorize, express.json({ limit: "2mb" }), route(async (req, res) => {
    let capture;
    try {
      capture = parseClockScene(req.body);
    } catch {
      return res.status(400).json({ error: "The photo, sky sweep, or Sun clock strings are invalid." });
    }
    const source = await getClockSceneSource(capture);
    if (!source) return res.status(404).json({ error: "The photo is no longer in this clock." });
    const { imageUrl } = describeClockImage(source, mediaBaseUrl);
    if (!imageUrl || imageUrl !== capture.imageUrl) {
      return res.status(409).json({ error: "The clock photo changed. Reload the clock and capture it again." });
    }

    const sceneId = await saveClockScene({
      requestId: capture.requestId, groupId: source.groupId, photoId: capture.photoId,
      clock: source.clock, industrialMomentUtc: capture.industrialMomentUtc, schemaVersion: capture.schemaVersion,
      scene: {
        composition,
        photo: { ...capture.photo, imageUrl },
        sky: capture.sky,
        clockStrings: { ...capture.clockStrings, css: await clockStringStyles() },
      },
    });
    res.status(201).json({ sceneId });
  }));

  return router;
}

export function createClockSceneLibraryRouter() {
  const router = express.Router();
  router.get("/", route(async (req, res) => {
    const afterId = Number(req.query.afterId ?? 0);
    const limit = Number(req.query.limit ?? 50);
    if ((String(afterId) !== req.query.afterId && req.query.afterId !== undefined)
      || (String(limit) !== req.query.limit && req.query.limit !== undefined)
      || (afterId !== 0 && !validId(afterId)) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ error: "Invalid pagination. Use afterId and limit (1–100)." });
    }
    const rows = await listClockScenes({ afterId, limit: limit + 1 });
    const items = rows.slice(0, limit);
    res.json({ items, nextAfterId: rows.length > limit ? items.at(-1).sceneId : null });
  }));

  router.get("/:sceneId", route(async (req, res) => {
    const sceneId = Number(req.params.sceneId);
    if (!validId(sceneId) || String(sceneId) !== req.params.sceneId) {
      return res.status(400).json({ error: "Provide a scene export ID." });
    }
    const scene = await getClockScene(sceneId);
    if (!scene) return res.status(404).json({ error: "Scene export not found." });
    res.json(scene);
  }));
  return router;
}
