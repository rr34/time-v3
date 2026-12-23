import { useLayoutEffect, useRef, useState } from "react";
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

export function useClockImage(
  imageSrc: string,
  imageVariants: ClockImageVariant[] | undefined,
  refWidth: number,
  refHeight: number,
) {
  const artworkRef = useRef<HTMLDivElement>(null);
  const [display, setDisplay] = useState({ width: 0, height: 0, pixelRatio: 1 });
  const hasVariants = Boolean(imageVariants?.length);

  useLayoutEffect(() => {
    const artwork = artworkRef.current;
    if (!artwork || !hasVariants) return;
    const measure = () => {
      const { width, height } = artwork.getBoundingClientRect();
      const pixelRatio = window.devicePixelRatio || 1;
      setDisplay(previous => previous.width === width && previous.height === height &&
        previous.pixelRatio === pixelRatio ? previous : { width, height, pixelRatio });
    };
    let resolution: MediaQueryList;
    const watchResolution = () => {
      resolution?.removeEventListener("change", watchResolution);
      measure();
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      resolution.addEventListener("change", watchResolution);
    };
    watchResolution();
    const observer = new ResizeObserver(measure);
    observer.observe(artwork);
    return () => {
      observer.disconnect();
      resolution.removeEventListener("change", watchResolution);
    };
  }, [hasVariants, refWidth, refHeight]);

  const displayUrl = selectClockImage(imageSrc, imageVariants, refWidth, refHeight,
    display.width, display.height, display.pixelRatio);

  return { artworkRef, displayUrl };
}
