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
        <button type="button" className="clock-arrow-button" aria-label="Previous photo" onClick={onPrevious} disabled={!canChangePhoto}>
          <span aria-hidden="true">←</span>
        </button>
        <button type="button" className="clock-arrow-button" aria-label="Next photo" onClick={onNext} disabled={!canChangePhoto}>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}

export function ClockSectionButton({ direction, onClick }: { direction: "up" | "down"; onClick: () => void }) {
  return (
    <button type="button" className={`clock-section-button clock-section-button--${direction}`} onClick={onClick}>
      {direction === "down" ? "Clock Strings" : "Clock Gallery"}
      <span className="clock-section-chevron" aria-hidden="true" />
    </button>
  );
}
