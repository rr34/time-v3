import { ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { ClockImageVariant } from "../types/interfaces";
import { formatIndustrialDate, msToTime, useIntervalTimestamp } from "../utils/functions";
import { selectClockImage } from "./clockImageSizing";

interface ClockScreenFrameProps {
  refWidth: number;
  refHeight: number;
  imageSrc: string;
  imageVariants?: ClockImageVariant[];
  MomentsArray: string[];
  frameIndex: number;
  GSTitle?: string;
  children?: ReactNode;
}

function ClockScreenFrame({ refWidth, refHeight, imageSrc, imageVariants, MomentsArray, frameIndex, GSTitle, children }: ClockScreenFrameProps) {
  const nowFast = useIntervalTimestamp(100); // update every tenth of second
  const nowMinute = useIntervalTimestamp(60 * 1000); // update every minute
  const frameTimestampMs = MomentsArray[frameIndex] ? Date.parse(MomentsArray[frameIndex]) : Number.NaN;
  const frameDateLabel = Number.isFinite(frameTimestampMs) ? formatIndustrialDate(frameTimestampMs, false) : "Unknown date";
  const gsTitleText = GSTitle?.trim();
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

  return (
    <div className="aspect-container">
      <div ref={artworkRef} className="clock-artwork" style={{
        aspectRatio: `${refWidth} / ${refHeight}`,
        width: `min(100%, ${100 * refWidth / refHeight}dvh)`,
      }}>
        {children}
        {displayUrl && <img src={displayUrl} className="clock-image" alt="Clock" />}
      </div>
      <div style={{ position: "absolute", bottom: 10, left: 10, color: "white", fontSize: "12px", backgroundColor: "rgba(0, 0, 0, 0.4)", padding: "6px 10px", borderRadius: "6px" }}>
        <div>
          {(() => {
            const beginning_relative = Date.parse(MomentsArray[0]) - nowMinute;
            const end_relative = Date.parse(MomentsArray[MomentsArray.length - 1]) - nowMinute;
            return "Showing time period " + msToTime(beginning_relative, false) + " to +" + msToTime(end_relative, false);
          })()}
        </div>
        <div>
          {"Lapse progress: now " + (frameTimestampMs - nowFast < 0 ? "-" : "+") + msToTime(Math.abs(frameTimestampMs - nowFast), false)}
        </div>
        <div>
          {displayUrl}
        </div>
      </div>
      <div style={{ position: "absolute", bottom: 12, left: "50%", transform: "translateX(-50%)", color: "white", fontSize: "30px", backgroundColor: "rgba(0, 0, 0, 0.5)", padding: "6px 14px", borderRadius: "8px", letterSpacing: "0.02em", textAlign: "center" }}>
        {gsTitleText && <div>{gsTitleText}</div>}
        <div>{frameDateLabel}</div>
      </div>
    </div>
  );
}

export default ClockScreenFrame;
