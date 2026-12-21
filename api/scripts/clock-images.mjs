import { createHash } from "node:crypto";
import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  closeDatabase, getClockImageInventory, getPhotoForClockImage, setClockImageKey,
} from "../database.js";
import { clockImageCacheControl } from "../../cloudflare/time-v3-images/media.mjs";

const maxBytes = 100_000_000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function readClockPng(filename, tag) {
  const file = await open(filename, "r");
  try {
    const stats = await file.stat();
    const { size } = stats;
    if (!stats.isFile() || size < 33 || size > maxBytes) {
      throw new Error("Expected a PNG file no larger than 100 MB.");
    }
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await file.read(bytes, 0, size, 0);
    if (bytesRead !== size || (await file.stat()).size !== size) {
      throw new Error("Image changed while it was being read.");
    }
    if (!bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 ||
        bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("Invalid PNG header.");
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width === 0 || height === 0 || width > 12000 || height > 12000 || width * height > 100_000_000) {
      throw new Error("PNG exceeds Cloudflare's image dimension or area limits.");
    }
    const [refWidth, refHeight] = tag["awim Ref Image Size in Pixels"] ?? [];
    if (!(refWidth > 0 && refHeight > 0) ||
        Math.abs(width * refHeight - height * refWidth) > Math.max(width, height, refWidth, refHeight)) {
      throw new Error("PNG aspect ratio does not match the AWIM calibration. Export the full calibrated frame.");
    }
    return { bytes, width, height };
  } finally {
    await file.close();
  }
}

function r2FromEnvironment() {
  const {
    R2_ACCOUNT_ID, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
  } = process.env;
  const endpoint = R2_ENDPOINT || (R2_ACCOUNT_ID && `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
  if (!endpoint || !R2_BUCKET || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw new Error("Configure R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_ACCOUNT_ID or R2_ENDPOINT.");
  }
  return {
    bucket: R2_BUCKET,
    client: new S3Client({
      endpoint, region: "auto", forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    }),
  };
}

async function publish(photoId, filename, r2, replace = false) {
  const photo = await getPhotoForClockImage(photoId);
  if (!photo) throw new Error("Photo must have an AWIM tag and belong to a public clock or glockenspiel group.");
  const tag = typeof photo.awimTag === "string" ? JSON.parse(photo.awimTag) : photo.awimTag;
  const { bytes, width, height } = await readClockPng(filename, tag);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const key = `clock/${photoId}/${hash}.png`;
  if (photo.ClockImageObjectKey && photo.ClockImageObjectKey !== key && !replace) {
    throw new Error("An image is already linked. Pass --replace to publish a new version.");
  }
  if (!r2) {
    console.log(`DRY RUN photo ${photoId}: ${width} × ${height}, ${bytes.length} bytes → ${key}`);
    return;
  }

  const object = { Bucket: r2.bucket, Key: key };
  try {
    await r2.client.send(new PutObjectCommand({
      ...object, IfNoneMatch: "*", Body: bytes, ContentType: "image/png",
      ContentMD5: createHash("md5").update(bytes).digest("base64"),
      CacheControl: clockImageCacheControl,
      Metadata: { sha256: hash, width: String(width), height: String(height) },
    }));
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 412) throw error;
  }
  const remote = await r2.client.send(new HeadObjectCommand(object));
  if (remote.ContentLength !== bytes.length || remote.ContentType !== "image/png" ||
      remote.Metadata?.sha256 !== hash || remote.Metadata?.width !== String(width) ||
      remote.Metadata?.height !== String(height)) {
    throw new Error("R2 object verification failed.");
  }
  if (photo.ClockImageObjectKey !== key && !await setClockImageKey(photo, key)) {
    const current = await getPhotoForClockImage(photoId);
    if (current?.ClockImageObjectKey !== key) throw new Error("Photo changed during upload. Review and retry.");
  }
  console.log(`Published photo ${photoId}: ${key}`);
}

async function backfill(directory, r2) {
  const filesByBasename = new Map();
  for (const file of await readdir(directory, { withFileTypes: true })) {
    const extension = path.extname(file.name);
    if (!file.isFile() || extension.toLowerCase() !== ".png") continue;
    const basename = path.basename(file.name, extension);
    const matches = filesByBasename.get(basename) ?? [];
    matches.push(path.join(directory, file.name));
    filesByBasename.set(basename, matches);
  }
  const photosByBasename = new Map();
  let problems = 0;
  for (const photo of await getClockImageInventory()) {
    if (!photo.Basename) {
      if (!photo.ClockImageObjectKey && photo.IsPublic && photo.HasTag) {
        console.warn(`Photo ${photo.photo_id} has no legacy label. Publish it by photo ID.`);
        problems += 1;
      }
      continue;
    }
    const matches = photosByBasename.get(photo.Basename) ?? [];
    matches.push(photo);
    photosByBasename.set(photo.Basename, matches);
  }

  for (const [basename, files] of filesByBasename) {
    const matches = photosByBasename.get(basename) ?? [];
    if (!matches.length) {
      console.warn(`Unmatched local PNG: ${basename}`);
      problems += 1;
      continue;
    }
    if (matches.length > 1 || files.length > 1) {
      console.warn(`Ambiguous match: ${basename} (${matches.length} rows, ${files.length} files)`);
      problems += 1;
      continue;
    }
    const [photo] = matches;
    if (photo.ClockImageObjectKey) continue;
    if (!photo.IsPublic || !photo.HasTag) {
      console.warn(`Skipping photo ${photo.photo_id}: no public clock group or AWIM tag.`);
      continue;
    }
    try {
      await publish(photo.photo_id, files[0], r2);
    } catch (error) {
      console.error(`Photo ${photo.photo_id}: ${error.message}`);
      problems += 1;
    }
  }
  for (const [basename, photos] of photosByBasename) {
    if (filesByBasename.has(basename)) continue;
    for (const photo of photos) {
      if (!photo.ClockImageObjectKey && photo.IsPublic && photo.HasTag) {
        console.warn(`Missing local PNG for photo ${photo.photo_id}: ${basename}`);
        problems += 1;
      }
    }
  }
  if (problems) process.exitCode = 1;
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { commit: { type: "boolean" }, replace: { type: "boolean" } },
  });
  const [mode, target, filename] = positionals;
  const isBackfill = mode === "backfill" && positionals.length <= 2 && !values.replace;
  const isPublish = mode === "publish" && positionals.length === 3 &&
    /^[1-9][0-9]*$/u.test(target) && Number.isSafeInteger(Number(target));
  if (!isBackfill && !isPublish) {
    throw new Error("Usage: npm run clock-images -- backfill [directory] [--commit]\n" +
      "       npm run clock-images -- publish <photo_id> <png_file> [--replace] [--commit]");
  }
  const r2 = values.commit ? r2FromEnvironment() : null;
  try {
    if (isBackfill) {
      await backfill(target ?? fileURLToPath(new URL("../public/clockimages", import.meta.url)), r2);
    } else {
      await publish(Number(target), filename, r2, values.replace);
    }
  } finally {
    r2?.client.destroy();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
