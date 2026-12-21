import { createHash } from "node:crypto";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { clockImageCacheControl } from "../cloudflare/time-v3-images/media.mjs";

export const clockPngMaxBytes = 100_000_000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export class ClockImageInputError extends Error {}

export function prepareClockPng(photo, bytes, { requireAlpha = false } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || bytes.length > clockPngMaxBytes) {
    throw new ClockImageInputError("Expected a PNG file no larger than 100 MB.");
  }
  if (!bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new ClockImageInputError("Invalid PNG header.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0 || width > 12000 || height > 12000 || width * height > 100_000_000) {
    throw new ClockImageInputError("PNG exceeds Cloudflare's image dimension or area limits.");
  }
  if (requireAlpha) {
    const colorType = bytes[25];
    let hasAlpha = colorType === 4 || colorType === 6;
    let hasImageData = false;
    let hasEnd = false;
    for (let offset = 33; offset + 12 <= bytes.length;) {
      const length = bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      offset += length + 12;
      if (offset > bytes.length) break;
      if (type === "tRNS" && length > 0 && !hasImageData) hasAlpha = true;
      if (type === "IDAT" && length > 0) hasImageData = true;
      if (type === "IEND") {
        hasEnd = length === 0 && offset === bytes.length;
        break;
      }
    }
    if (!hasImageData || !hasEnd) throw new ClockImageInputError("Incomplete PNG image.");
    if (!hasAlpha) throw new ClockImageInputError("Use a PNG exported with transparency for the clock.");
  }
  let tag;
  try {
    tag = typeof photo.awimTag === "string" ? JSON.parse(photo.awimTag) : photo.awimTag;
  } catch {
    throw new ClockImageInputError("The photo has an invalid AWIM tag.");
  }
  const referenceSize = tag?.["awim Ref Image Size in Pixels"];
  const [refWidth, refHeight] = Array.isArray(referenceSize) ? referenceSize : [];
  if (!Number.isFinite(refWidth) || !Number.isFinite(refHeight) || !(refWidth > 0 && refHeight > 0) ||
      Math.abs(width * refHeight - height * refWidth) > Math.max(width, height, refWidth, refHeight)) {
    throw new ClockImageInputError("PNG aspect ratio does not match the AWIM calibration. Export the full calibrated frame.");
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  return { bytes, width, height, hash, key: `clock/${photo.photo_id}/${hash}.png` };
}

export function clockR2FromEnvironment(env = process.env) {
  const { R2_ACCOUNT_ID, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = env;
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

export async function uploadClockPng(r2, { bytes, width, height, hash, key }, abortSignal) {
  const object = { Bucket: r2.bucket, Key: key };
  try {
    await r2.client.send(new PutObjectCommand({
      ...object, IfNoneMatch: "*", Body: bytes, ContentType: "image/png",
      ContentMD5: createHash("md5").update(bytes).digest("base64"),
      CacheControl: clockImageCacheControl,
      Metadata: { sha256: hash, width: String(width), height: String(height) },
    }), { abortSignal });
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 412) throw error;
  }
  const remote = await r2.client.send(new HeadObjectCommand(object), { abortSignal });
  if (remote.ContentLength !== bytes.length || remote.ContentType !== "image/png" ||
      remote.Metadata?.sha256 !== hash || remote.Metadata?.width !== String(width) ||
      remote.Metadata?.height !== String(height)) {
    throw new Error("R2 object verification failed.");
  }
}
