import { useEffect, useRef, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import type { ClockImageVariant } from "../types/interfaces";
import { formatIndustrialDate, msToTime } from "../utils/functions";
import { useClockImage } from "./clockImageSizing";

interface ClockScreenFrameProps {
  refWidth: number;
  refHeight: number;
  imageSrc: string;
  imageVariants?: ClockImageVariant[];
  photoName?: string | null;
  MomentsArray: string[];
  frameIndex: number;
  largeDate?: boolean;
  children?: ReactNode;
}

function ClockScreenFrame({ refWidth, refHeight, imageSrc, imageVariants, photoName, MomentsArray, frameIndex, largeDate, children }: ClockScreenFrameProps) {
  const frameTimestampMs = MomentsArray[frameIndex] ? Date.parse(MomentsArray[frameIndex]) : Number.NaN;
  const frameDateLabel = Number.isFinite(frameTimestampMs) ? formatIndustrialDate(frameTimestampMs, false) : "Unknown date";
  const { artworkRef, displayUrl } = useClockImage(imageSrc, imageVariants, refWidth, refHeight);
  const [searchParams] = useSearchParams();
  const debug = searchParams.get("debug") === "1";
  const lastDiagnostics = useRef("");

  useEffect(() => {
    if (!debug || !Number.isFinite(frameTimestampMs)) return;

    const startMs = Date.parse(MomentsArray[0]);
    const endMs = Date.parse(MomentsArray[MomentsArray.length - 1]);
    const photo = photoName || imageSrc;
    const logPlayback = () => {
      const now = Date.now();
      const timePeriod = `Showing time period ${msToTime(startMs - now, false)} to ${msToTime(endMs - now, false, true)}`;
      const lapseProgress = `Lapse progress: now ${msToTime(frameTimestampMs - now, false, true)}`;
      const diagnostics = `${photo}\n${displayUrl}\n${timePeriod}\n${lapseProgress}`;
      if (diagnostics === lastDiagnostics.current) return;

      lastDiagnostics.current = diagnostics;
      console.info("Clock playback", { photo, imageUrl: displayUrl, timePeriod, lapseProgress });
    };

    logPlayback();
    const timer = window.setInterval(logPlayback, 100);
    return () => window.clearInterval(timer);
  }, [debug, displayUrl, frameTimestampMs, imageSrc, MomentsArray, photoName]);

  return (
    <div className="aspect-container">
      <div ref={artworkRef} className="clock-artwork" style={{
        aspectRatio: `${refWidth} / ${refHeight}`,
        width: `min(100%, ${100 * refWidth / refHeight}dvh)`,
      }}>
        {children}
        {displayUrl && <img src={displayUrl} className="clock-image" alt="Clock" />}
      </div>
      <div className={`clock-frame-date${largeDate ? " clock-frame-date--large" : ""}`}>{frameDateLabel}</div>
    </div>
  );
}

export default ClockScreenFrame;
