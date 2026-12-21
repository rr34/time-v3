export const clockImageKeyPattern = /^clock\/[1-9][0-9]*\/[0-9a-f]{64}\.png$/u;

// Bounding boxes in physical pixels. Every preset preserves the full frame.
export const clockImagePresets = {
  phone640: { width: 640, height: 640 },
  phone960: { width: 960, height: 960 },
  phone1280: { width: 1280, height: 1280 },
  hd: { width: 1920, height: 1080 },
  qhd: { width: 2560, height: 1440 },
  uhd: { width: 3840, height: 2160 },
};

export const clockImageCacheControl = "public, max-age=31536000, immutable";
