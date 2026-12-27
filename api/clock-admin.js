import { timingSafeEqual } from "node:crypto";
import express from "express";
import {
  addAdminPhotosToGroup, createAdminGroup, createAdminLocation, getAdminPhoto, getClockPublishTarget, linkClockPublication,
  listAdminGroups, listAdminLocations, listAdminPhotos, setAdminClockVisibility, updateAdminPhoto,
} from "./database.js";
import { describeClockImage } from "./clock-images.js";
import { createClockSceneLibraryRouter } from "./clock-scenes.js";
import {
  ClockImageInputError, clockPngMaxBytes, clockR2FromEnvironment, prepareClockPng, uploadClockPng,
} from "./clock-image-publishing.js";

const tokenPattern = /^[A-Za-z0-9]{48,128}$/u;
const loopbackAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const maximumId = 2_147_483_647;
const clockVisibilities = new Set(["public", "unlisted"]);

function integer(value, minimum, maximum) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/u.test(value)) return null;
  const number = Number(value);
  return number >= minimum && number <= maximum ? number : null;
}

function pagination(query) {
  const afterId = integer(query.afterId ?? "0", 0, maximumId);
  const limit = integer(query.limit ?? "50", 1, 100);
  return afterId === null || limit === null ? null : { afterId, limit };
}

function page(rows, limit, idField) {
  const items = rows.slice(0, limit);
  return { items, nextAfterId: rows.length > limit ? items.at(-1)[idField] : null };
}

function validId(value) {
  return Number.isInteger(value) && value >= 1 && value <= maximumId;
}

function distinctIds(value, limit = 100) {
  return Array.isArray(value) && value.length <= limit && value.every(validId) && new Set(value).size === value.length
    ? value : null;
}

function trimmedName(value, maximum) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length && name.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(name) ? name : null;
}

function photoSummary(photo, mediaBaseUrl) {
  return {
    ...photo,
    hasAwimTag: Boolean(photo.hasAwimTag),
    ...describeClockImage({
      photo_id: photo.photoId, ClockImageObjectKey: photo.clockImageObjectKey,
    }, mediaBaseUrl),
  };
}

export function createClockAdminRouter({ token, mediaBaseUrl }) {
  const router = express.Router();
  const adminCredential = tokenPattern.test(token ?? "")
    ? Buffer.from(token) : null;
  let r2;
  let publishing = false;

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!loopbackAddresses.has(req.socket.remoteAddress)) {
      return res.status(404).json({ error: "Not found." });
    }
    if (!adminCredential) return res.status(503).json({ error: "Clock management is disabled." });
    const provided = /^Bearer (.+)$/i.exec(req.get("Authorization") ?? "")?.[1];
    if (provided?.length !== adminCredential.length || !tokenPattern.test(provided)
      || !timingSafeEqual(Buffer.from(provided), adminCredential)) {
      return res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Clock admin credential required." });
    }
    next();
  });

  const route = (handler) => (req, res, next) => handler(req, res).catch(next);

  router.use("/scenes", createClockSceneLibraryRouter());

  router.get("/groups", route(async (req, res) => {
    const paging = pagination(req.query);
    if (!paging) return res.status(400).json({ error: "Invalid pagination. Use afterId and limit (1–100)." });
    const rows = await listAdminGroups({ ...paging, limit: paging.limit + 1 });
    res.json(page(rows, paging.limit, "groupId"));
  }));

  router.get("/locations", route(async (req, res) => {
    const paging = pagination(req.query);
    if (!paging) return res.status(400).json({ error: "Invalid pagination. Use afterId and limit (1–100)." });
    const rows = await listAdminLocations({ ...paging, limit: paging.limit + 1 });
    res.json(page(rows, paging.limit, "locationId"));
  }));

  const parseJson = express.json({ limit: "16kb" });
  router.post("/groups", parseJson, route(async (req, res) => {
    const { type, name: inputName, slug: inputSlug, visibility } = req.body ?? {};
    const name = trimmedName(inputName, type === "tag" ? 255 : 256);
    if (!name || !["clock", "tag"].includes(type)) return res.status(400).json({ error: "Enter a name for a clock or tag." });
    if (visibility !== undefined && (type !== "clock" || !clockVisibilities.has(visibility))) {
      return res.status(400).json({ error: "Clock visibility must be public or unlisted." });
    }
    if (type === "clock" && inputSlug !== undefined && typeof inputSlug !== "string") {
      return res.status(400).json({ error: "Enter a clock slug using letters, digits, and hyphens." });
    }
    const slug = type === "clock" ? (inputSlug?.trim() || name.normalize("NFKD").replace(/\p{M}/gu, "")
      .toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "")) : null;
    if (slug !== null && (slug.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug))) {
      return res.status(400).json({ error: "Use a clock slug of up to 100 lowercase letters, digits, and hyphens." });
    }
    res.json(await createAdminGroup({ type, name, slug, visibility }));
  }));

  router.patch("/groups/:groupId", parseJson, route(async (req, res) => {
    const groupId = integer(req.params.groupId, 1, maximumId);
    const { visibility } = req.body ?? {};
    if (groupId === null || !clockVisibilities.has(visibility)) {
      return res.status(400).json({ error: "Provide a clock group ID and set visibility to public or unlisted." });
    }
    res.json(await setAdminClockVisibility(groupId, visibility));
  }));

  router.post("/groups/:groupId/photos", parseJson, route(async (req, res) => {
    const groupId = integer(req.params.groupId, 1, maximumId);
    const photoIds = distinctIds(req.body?.photoIds, 1000);
    if (groupId === null || !photoIds?.length) {
      return res.status(400).json({ error: "Choose a clock or tag and 1–1,000 distinct photos." });
    }
    res.json(await addAdminPhotosToGroup(groupId, photoIds));
  }));

  router.post("/locations", parseJson, route(async (req, res) => {
    const { name: inputName, latitude, longitude } = req.body ?? {};
    const name = trimmedName(inputName, 255);
    if (!name || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
        !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
      return res.status(400).json({ error: "Enter a town square name, latitude from −90 to 90, and longitude from −180 to 180." });
    }
    res.json(await createAdminLocation({ name, latitude, longitude }));
  }));

  router.get("/photos", route(async (req, res) => {
    const paging = pagination(req.query);
    const groupId = integer(req.query.groupId ?? "0", 0, maximumId);
    if (!paging || groupId === null || (groupId === 0 && req.query.groupId !== undefined)) {
      return res.status(400).json({ error: "Invalid groupId or pagination. Use a positive group ID and limit (1–100)." });
    }
    const rows = await listAdminPhotos({ ...paging, limit: paging.limit + 1, groupId: groupId || null });
    const result = page(rows, paging.limit, "photoId");
    res.json({ ...result, items: result.items.map(photo => photoSummary(photo, mediaBaseUrl)) });
  }));

  router.get("/photos/:photoId", route(async (req, res) => {
    const photoId = integer(req.params.photoId, 1, maximumId);
    if (photoId === null) return res.status(400).json({ error: "Invalid photo ID." });
    const photo = await getAdminPhoto(photoId);
    if (!photo) return res.status(404).json({ error: "AWIM photo not found." });
    res.json(photoSummary(photo, mediaBaseUrl));
  }));

  router.patch("/photos/:photoId", parseJson, route(async (req, res) => {
    const photoId = integer(req.params.photoId, 1, maximumId);
    const { locationId, addGroupIds: adds = [], removeGroupIds: removes = [] } = req.body ?? {};
    const addGroupIds = distinctIds(adds);
    const removeGroupIds = distinctIds(removes);
    if (photoId === null || (locationId != null && !validId(locationId)) || !addGroupIds || !removeGroupIds
      || addGroupIds.some((id) => removeGroupIds.includes(id))) {
      return res.status(400).json({ error: "Provide a valid photo, town square, and distinct membership changes." });
    }
    if (locationId === undefined && !addGroupIds.length && !removeGroupIds.length) {
      return res.status(400).json({ error: "Provide at least one photo change." });
    }
    const photo = await updateAdminPhoto(photoId, { locationId, addGroupIds, removeGroupIds });
    res.json(photoSummary(photo, mediaBaseUrl));
  }));

  const parsePng = express.raw({ type: "image/png", limit: clockPngMaxBytes, inflate: false });
  router.put("/groups/:groupId/photos/:photoId", route(async (req, res) => {
    const groupId = integer(req.params.groupId, 1, maximumId);
    const photoId = integer(req.params.photoId, 1, maximumId);
    if (groupId === null || photoId === null) return res.status(400).json({ error: "Invalid group or photo ID." });
    if (!req.is("image/png")) return res.status(415).json({ error: "Send the finished PNG as image/png." });
    if (!mediaBaseUrl) return res.status(503).json({ error: "Clock image delivery is not configured." });
    if (publishing) return res.set("Retry-After", "3").status(503).json({ error: "Another clock image upload is in progress." });
    publishing = true;
    try {
      if (!r2) {
        try {
          r2 = clockR2FromEnvironment();
        } catch {
          return res.status(503).json({ error: "Clock image storage is not configured." });
        }
      }
      const { group, photo } = await getClockPublishTarget(groupId, photoId);
      if (!group) return res.status(404).json({ error: "Clock or glockenspiel group not found." });
      if (!photo) return res.status(404).json({ error: "AWIM photo not found." });
      if (!photo.awimTag) return res.status(409).json({ error: "Finalize the AWIM tag before publishing." });
      await new Promise((resolve, reject) => parsePng(req, res, error => error ? reject(error) : resolve()));
      const image = prepareClockPng(photo, req.body, { requireAlpha: true });
      if (photo.ClockImageObjectKey && photo.ClockImageObjectKey !== image.key) {
        return res.status(409).json({ error: "This photo already has a different published PNG." });
      }
      try {
        await uploadClockPng(r2, image, AbortSignal.timeout(180_000));
      } catch (error) {
        console.error("Clock PNG upload failed:", error.name, error.$metadata?.httpStatusCode);
        return res.status(502).json({ error: "Could not upload and verify the PNG in R2." });
      }
      const linkedGroup = await linkClockPublication({ groupId, photoId, expectedTag: photo.awimTag, key: image.key });
      if (!linkedGroup) return res.status(409).json({ error: "The photo or group changed during publication. Reload and review." });
      const { imageUrl } = describeClockImage({ photo_id: photoId, ClockImageObjectKey: image.key }, mediaBaseUrl);
      res.json({
        photoId, group: linkedGroup, clockImageObjectKey: image.key, imageUrl,
        width: image.width, height: image.height, byteSize: image.bytes.length,
      });
    } finally {
      publishing = false;
    }
  }));

  router.use((_req, res) => res.status(404).json({ error: "Clock management route not found." }));
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.catalogStatus) return res.status(error.catalogStatus).json({ error: error.message });
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Clock management request must contain valid JSON." });
    if (error instanceof ClockImageInputError) return res.status(422).json({ error: error.message });
    if (error.status === 413) return res.status(413).json({ error: "Clock management request is too large." });
    if (error.status === 415) return res.status(415).json({ error: "Send an uncompressed HTTP body with Content-Type: image/png." });
    if (error.status === 400) return res.status(400).json({ error: "Could not read the PNG request body." });
    console.error("Clock management request failed:", error.name, error.code);
    return res.status(500).json({ error: "Clock management request failed." });
  });
  return router;
}
