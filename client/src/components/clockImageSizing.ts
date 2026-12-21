import type { ClockImageVariant } from "../types/interfaces";

export function selectClockImage(
  imageUrl: string,
  variants: ClockImageVariant[] | undefined,
  referenceWidth: number,
  referenceHeight: number,
  displayWidth: number,
  displayHeight: number,
  pixelRatio: number,
): string {
  if (!variants?.length) return imageUrl;
  if (displayWidth <= 0 || displayHeight <= 0) return "";

  const displayScale = Math.min(displayWidth / referenceWidth, displayHeight / referenceHeight);
  const targetScale = displayScale * pixelRatio;
  let smallestEnough = Infinity;
  let largestScale = 0;
  let selected: ClockImageVariant | undefined;
  let largest: ClockImageVariant | undefined;
  for (const variant of variants) {
    const scale = Math.min(variant.width / referenceWidth, variant.height / referenceHeight);
    if (scale >= targetScale && scale < smallestEnough) {
      smallestEnough = scale;
      selected = variant;
    }
    if (scale > largestScale) {
      largestScale = scale;
      largest = variant;
    }
  }
  return (selected ?? largest)?.url ?? imageUrl;
}
