import { clockImageKeyPattern, clockImagePresets } from "../cloudflare/time-v3-images/media.mjs";

export function describeClockImage(photo, mediaBaseUrl) {
  const { photo_id: photoId, Basename: basename, ClockImageObjectKey: key } = photo;
  if (mediaBaseUrl && typeof key === "string" && clockImageKeyPattern.test(key) &&
      key.startsWith(`clock/${photoId}/`)) {
    return {
      imageUrl: `${mediaBaseUrl}/images/original/${key}`,
      imageVariants: Object.entries(clockImagePresets).map(([name, box]) => ({
        ...box, url: `${mediaBaseUrl}/images/${name}/${key}`,
      })),
    };
  }
  if (basename) return { imageUrl: `clockimages/${encodeURIComponent(basename)}.png` };
  return { imageUrl: null };
}
