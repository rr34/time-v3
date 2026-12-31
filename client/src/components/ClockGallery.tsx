import { useState } from "react";
import ClockScreen, { ClockScreenMode } from "./ClockScreen";
import ClockIntro from "./ClockIntro";
import { BodiesDict, ImagesSet } from "../types/interfaces";
import type { ClockGalleryStage } from "../utils/useClockGalleryData";

interface ClockGalleryProps {
  stage: ClockGalleryStage;
  error: boolean;
  MomentsArray: string[];
  photoIds: string[];
  imagesSet: ImagesSet;
  astroData: BodiesDict;
  bodiesInImages: Record<string, BodiesDict>;
  MagRankAllMax: number;
  RepeatLimit: number;
  frameDuration: number;
  currentIndex: number;
  setCurrentIndex: (i: number) => void;
  mode?: ClockScreenMode;
  hourMarkSelection?: string;
  showIntro?: boolean;
  onIntroComplete?: () => void;
}
function ClockGallery({ stage, error, MomentsArray, photoIds, imagesSet, astroData, bodiesInImages, MagRankAllMax, RepeatLimit, frameDuration, currentIndex, setCurrentIndex, mode, hourMarkSelection, showIntro, onIntroComplete }: ClockGalleryProps) {
  const [handoff, setHandoff] = useState(false);

  if (error) return <p role="status">The sky data couldn’t be loaded.</p>;
  if (stage === "ready" && photoIds.length === 0) return <p>No clock photos matched.</p>;
  const index = currentIndex % photoIds.length;
  const playableOffset = photoIds.findIndex((_, offset) => imagesSet[photoIds[(index + offset) % photoIds.length]]?.imageUrl);
  if (stage === "ready" && playableOffset < 0) return <p>No clock photos have an image yet.</p>;
  const playableIndex = (index + playableOffset) % photoIds.length;
  const photoId = photoIds[playableIndex];
  const photo = playableOffset < 0 ? undefined : imagesSet[photoId];
  const apiBase = new URL(`${(import.meta.env.VITE_BACKEND_URL ?? "").replace(/\/+$/u, "")}/`, window.location.origin);
  const imageSrc = photo?.imageUrl ? new URL(photo.imageUrl, apiBase).href : "";

  if (!showIntro && stage !== "ready") {
    return <p role="status">{stage === "photos" ? "Loading clock photographs…" : "Fitting the sky to the photographs…"}</p>;
  }

  return (
    <div className="clock-gallery">
      {stage === "ready" && (!showIntro || handoff) && photo && <ClockScreen
        MomentsArray={MomentsArray}
        imageSrc={imageSrc}
        imageVariants={photo.imageVariants}
        photoName={photo.basename}
        awimtag={photo.awimTag}
        astroData={astroData}
        bodiesInImage={bodiesInImages?.[photoId]}
        MagRankAllMax={MagRankAllMax}
        onAnimationComplete={() => setCurrentIndex((playableIndex + 1) % photoIds.length)}
        RepeatLimit={RepeatLimit}
        frameDuration={frameDuration}
        mode={mode}
        hourMarkSelection={hourMarkSelection}
      />}
      {showIntro && onIntroComplete && <ClockIntro
        stage={stage}
        photo={photo}
        imageSrc={imageSrc}
        moments={MomentsArray}
        astroData={astroData}
        bodies={bodiesInImages?.[photoId]}
        MagRankAllMax={MagRankAllMax}
        handoff={handoff}
        onHandoff={setHandoff}
        onComplete={onIntroComplete}
      />}
    </div>
  );
}

export default ClockGallery;
