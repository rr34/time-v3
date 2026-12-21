import ClockScreen, { ClockScreenMode } from "./ClockScreen";
import { BodiesDict, ImagesSet } from "../types/interfaces";

interface ClockGalleryProps {
  loading: boolean;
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
  GSTitle?: string;
}
function ClockGallery({ loading, MomentsArray, photoIds, imagesSet, astroData, bodiesInImages, MagRankAllMax, RepeatLimit, frameDuration, currentIndex, setCurrentIndex, mode, GSTitle }: ClockGalleryProps) {

  if (loading) return <p>Loading image, awimtag, astroData, bodiesInImageData. This can take some minutes.</p>;
  if (photoIds.length === 0) return <p>No clock photos matched.</p>;
  const index = currentIndex % photoIds.length;
  const photoId = photoIds[index];
  const photo = imagesSet[photoId];
  if (!photo?.imageUrl) return <p>This clock photo has no published image.</p>;
  const apiBase = new URL(`${(import.meta.env.VITE_BACKEND_URL ?? "").replace(/\/+$/u, "")}/`, window.location.origin);
  const imageSrc = new URL(photo.imageUrl, apiBase).href;

  return (
    <div>
      <ClockScreen
        MomentsArray={MomentsArray}
        imageSrc={imageSrc}
        imageVariants={photo.imageVariants}
        awimtag={photo.awimTag}
        astroData={astroData}
        bodiesInImage={bodiesInImages?.[photoId]}
        MagRankAllMax={MagRankAllMax}
        onAnimationComplete={() => setCurrentIndex((index + 1) % photoIds.length)}
        RepeatLimit={RepeatLimit}
        frameDuration={frameDuration}
        mode={mode}
        GSTitle={GSTitle}
      />
    </div>
  );
}

export default ClockGallery;
