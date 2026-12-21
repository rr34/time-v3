import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  closeDatabase, getClockImageInventory, getPhotoForClockImage, setClockImageKey,
} from "../database.js";
import { clockPngMaxBytes, clockR2FromEnvironment, prepareClockPng, uploadClockPng } from "../clock-image-publishing.js";

async function readClockPng(filename) {
  const file = await open(filename, "r");
  try {
    const stats = await file.stat();
    const { size } = stats;
    if (!stats.isFile() || size < 33 || size > clockPngMaxBytes) {
      throw new Error("Expected a PNG file no larger than 100 MB.");
    }
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await file.read(bytes, 0, size, 0);
    if (bytesRead !== size || (await file.stat()).size !== size) {
      throw new Error("Image changed while it was being read.");
    }
    return bytes;
  } finally {
    await file.close();
  }
}

async function publish(photoId, filename, r2, replace = false) {
  const photo = await getPhotoForClockImage(photoId);
  if (!photo) throw new Error("Photo must have an AWIM tag and belong to a public clock or glockenspiel group.");
  const image = prepareClockPng(photo, await readClockPng(filename));
  const { bytes, width, height, key } = image;
  if (photo.ClockImageObjectKey && photo.ClockImageObjectKey !== key && !replace) {
    throw new Error("An image is already linked. Pass --replace to publish a new version.");
  }
  if (!r2) {
    console.log(`DRY RUN photo ${photoId}: ${width} × ${height}, ${bytes.length} bytes → ${key}`);
    return;
  }

  await uploadClockPng(r2, image);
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
  const isBackfill = mode === "backfill" && positionals.length === 2 && Boolean(target) && !values.replace;
  const isPublish = mode === "publish" && positionals.length === 3 &&
    /^[1-9][0-9]*$/u.test(target) && Number.isSafeInteger(Number(target));
  if (!isBackfill && !isPublish) {
    throw new Error("Usage: npm run clock-images -- backfill <directory> [--commit]\n" +
      "       npm run clock-images -- publish <photo_id> <png_file> [--replace] [--commit]");
  }
  const r2 = values.commit ? clockR2FromEnvironment() : null;
  try {
    if (isBackfill) {
      await backfill(target, r2);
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
