interface GalleryControlsProps {
  opacity: number;
  onOpacityChange: (opacity: number) => void;
  onPrevious: () => void;
  onNext: () => void;
  canChangePhoto: boolean;
}

export function GalleryControls({ opacity, onOpacityChange, onPrevious, onNext, canChangePhoto }: GalleryControlsProps) {
  return (
    <div className="clock-gallery-controls">
      <input
        className="clock-opacity"
        type="range"
        min={10}
        max={100}
        value={opacity}
        aria-label="Foreground opacity"
        title="Foreground opacity"
        aria-orientation="vertical"
        aria-valuetext={`${opacity}%`}
        onChange={(event) => onOpacityChange(event.currentTarget.valueAsNumber)}
      />
      <div className="clock-photo-navigation" role="group" aria-label="Gallery photos">
        <button type="button" className="clock-icon-button" aria-label="Previous photo" onClick={onPrevious} disabled={!canChangePhoto}>
          <span className="clock-chevron clock-chevron--left" aria-hidden="true" />
        </button>
        <button type="button" className="clock-icon-button" aria-label="Next photo" onClick={onNext} disabled={!canChangePhoto}>
          <span className="clock-chevron clock-chevron--right" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function ClockSectionButton({ direction, onClick }: { direction: "up" | "down"; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`clock-icon-button clock-section-button clock-section-button--${direction}`}
      aria-label={direction === "down" ? "Show Sun and Moon details" : "Return to clock gallery"}
      onClick={onClick}
    >
      <span className={`clock-chevron clock-chevron--${direction}`} aria-hidden="true" />
    </button>
  );
}
import { useState } from "react";
import { clockShareUrl } from "../clockApp";


export function CopyClockLink() {
  const [copyStatus, setCopyStatus] = useState<"copied" | "manual" | null>(null);
  const link = clockShareUrl(window.location.href);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("manual");
    }
  }

  return (
    <div className="clock-share">
      <button type="button" className="glockenspiel-option clock-copy-link" onClick={copyLink}>
        <span className="clock-share-icon" aria-hidden="true" />
        Copy link to this clock
      </button>
      {copyStatus === "copied" && <p className="glockenspiel-status" role="status">Link copied.</p>}
      {copyStatus === "manual" && (
        <label className="clock-share-manual">
          Copy this link manually
          <input type="url" readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
    </div>
  );
}
