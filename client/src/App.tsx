import { useCallback, useMemo, useRef, useState } from "react";
import { useEffect } from "react";
import type { CSSProperties } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import './App.css';
import ClockStrings from "./components/ClockStrings";
import ClockGallery from './components/ClockGallery';
import { ClockSectionButton, GalleryControls } from "./components/ClockControls";
import { useClockGalleryData } from "./utils/useClockGalleryData";
import { BodyData, emptyBodyData, DailyEventsObj, emptyBodiesDict, BodiesDict, ImagesSet } from "./types/interfaces";
import { useIntervalTimestamp } from "./utils/functions";
import { clockAppPath, useClockInstall } from "./clockApp";

type GlockenspielType = "moonrise_month" | "sunset_year";
const glockenspielOptions: ReadonlyArray<{
  type: GlockenspielType;
  label: string;
  detail: string;
}> = [
  { type: "moonrise_month", label: "Moonrise Month", detail: "Next 30 moonrises (+2 hours)" },
  { type: "sunset_year", label: "Sunset Year", detail: "Sunset (30 minutes prior) every day for a year, 366 frames." },
];
const noGlockenspielPhotos: ImagesSet = {};

interface GlockenspielCatalog {
  clockKey: string;
  images?: Partial<Record<GlockenspielType, ImagesSet>>;
  error?: true;
}

function App() {
  
  const [foregroundOpacity, setForegroundOpacity] = useState(70);
  const [showStrings, setShowStrings] = useState(false);
  const [showGlockenspielPicker, setShowGlockenspielPicker] = useState(false);
  const [compactInstall, setCompactInstall] = useState(false);
  const [browserFullscreen, setBrowserFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const [fullscreenError, setFullscreenError] = useState("");
  const galleryRef = useRef<HTMLElement>(null);
  const stringsRef = useRef<HTMLElement>(null);
  const glockenspielPickerButton = useRef<HTMLButtonElement>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [galleryIntroSeen, setGalleryIntroSeen] = useState(false);
  const completeGalleryIntro = useCallback(() => setGalleryIntroSeen(true), []);
  const [gsCurrentIndex, setGsCurrentIndex] = useState(0);
  const [glockenspielRestartKey, setGlockenspielRestartKey] = useState(0);

  const [selectedGlockenspiel, setSelectedGlockenspiel] = useState<{ clockKey: string; type: GlockenspielType } | null>(null);
  const [glockenspielCatalog, setGlockenspielCatalog] = useState<GlockenspielCatalog | null>(null);
  const [glockenspielMoments, setGlockenspielMoments] = useState<string[]>([]);
  const [glockenspielLoading, setGlockenspielLoading] = useState(false);
  const [glockenspielError, setGlockenspielError] = useState<string | null>(null);

  
  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  const groupIdParam = searchParams.get("group_id");
  const groupSlugParam = searchParams.get("clock") ?? searchParams.get("group_slug");
  const tagsIncludeParam = searchParams.get("tagsinclude");
  const tagsExcludeParam = searchParams.get("tagsexclude");
  const tagFilters = useMemo(() => ({
    TagsInclude: (tagsIncludeParam ?? "").split(",").map(tag => tag.trim()).filter(Boolean),
    TagsExclude: (tagsExcludeParam ?? "").split(",").map(tag => tag.trim()).filter(Boolean),
  }), [tagsIncludeParam, tagsExcludeParam]);
  const hasTagFilters = tagFilters.TagsInclude.length > 0 || tagFilters.TagsExclude.length > 0;
  const MagRankAllMaxParam = searchParams.get("magrankallmax");
  const RepeatLimitParam = searchParams.get("frameduration");
  const frameDurationParam = searchParams.get("frameduration");
  const addHoursParam = searchParams.get("addhours");
  
  const groupSlug = useMemo(() => {
    const trimmed = groupSlugParam?.trim();
    return trimmed ? trimmed : null;
  }, [groupSlugParam]);

  const installPath = clockAppPath(groupSlug);
  const isInstallPage = pathname === installPath;
  const isInstalled = window.matchMedia("(display-mode: standalone)").matches
    || (isInstallPage && !browserFullscreen && window.matchMedia("(display-mode: fullscreen)").matches);
  const installEnabled = isInstallPage || (pathname === "/" && Boolean(groupSlug || (!groupIdParam && !hasTagFilters)));
  const { canInstall, install, installed: installComplete, isInstalling, manifestStatus, status: installStatus } = useClockInstall(groupSlug, installEnabled);
  const showInstallButton = canInstall || isInstalling;
  const showInstallPanel = showInstallButton && !compactInstall && !showGlockenspielPicker && !browserFullscreen;
  const fullscreenShortcut = navigator.userAgent.includes("CrOS") ? "Full Screen key"
    : navigator.platform.startsWith("Mac") ? "⌃⌘F" : "F11";

  useEffect(() => {
    const updateFullscreen = () => setBrowserFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  const groupId = useMemo(() => {
    const parsed = Number(groupIdParam);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    return hasTagFilters ? null : 1;
  }, [groupIdParam, hasTagFilters]);
  const groupQuery = useMemo(() => ({
    groupSlug,
    groupId,
    tagFilters,
  }), [groupSlug, groupId, tagFilters]);
  const clockKey = JSON.stringify([groupSlug ?? groupId, tagFilters]);
  const hasClock = Boolean(groupSlug) || groupId !== null;
  const catalog = glockenspielCatalog?.clockKey === clockKey ? glockenspielCatalog : null;
  const catalogLoaded = catalog?.images !== undefined;
  const availableGlockenspielen = glockenspielOptions.filter(({ type }) => catalog?.images?.[type]);
  const glockenspielType = selectedGlockenspiel?.clockKey === clockKey ? selectedGlockenspiel.type : null;
  const gsImagesSet = (glockenspielType && catalog?.images?.[glockenspielType]) || noGlockenspielPhotos;
  const MagRankAllMax = useMemo(() => (
    MagRankAllMaxParam ? Number(MagRankAllMaxParam) : 350), // 350 includes 12 from Orion and 7 from Cassiopeia.
    [MagRankAllMaxParam]);
  const RepeatLimit = useMemo(() => (
    RepeatLimitParam ? Number(RepeatLimitParam) : 1),
    [RepeatLimitParam]);
  const frameDuration = useMemo(() => (
    frameDurationParam ? Number(frameDurationParam) : 1.0),
    [frameDurationParam]);
  // Glockenspiel display parameters (hard-coded). Adjust here.
  const glockenspielFrameDurations = {
    moonrise_month: 2.0,
    sunset_year: 0.7,
  } as const;
  const addHours = useMemo(() => (
    addHoursParam ? Number(addHoursParam) : 0.0),
    [addHoursParam]);
  const LatDecFilter = true; // Filter example: with top 350 stars, for latitude of 40, declination > -50 filters out 58 stars leaving 292 possibly visible above horizon.

  const now15Min = useIntervalTimestamp(15 * 60 * 1000) + addHours*1000*60*60; // update every 15 minutes
  const nowDaily = useIntervalTimestamp(24 * 60 * 60 * 1000) + addHours*1000*60*60; // update just daily

  const momentsarray_animation = useMemo(() => {
    // The nightly sky cache is sampled every three minutes on the UTC grid.
    const stepMs = 3 * 60 * 1000;
    const center = Math.round(now15Min / stepMs) * stepMs;
    return Array.from({ length: 21 }, (_, index) =>
      new Date(center + (index - 10) * stepMs).toISOString()
    );
  }, [now15Min])
 
  const momentsarray_details = useMemo(() => {
    const momentscount: number = 15*60 + 1; // plus one makes the duration from the beginning to end match stepseconds times the first number.
    const stepsbefore: number = 0;
    const stepseconds: number = 1;
    const arr: string[] = [];
    for (let i = -stepsbefore; i < momentscount - stepsbefore; i++) {
      const idate = new Date(now15Min + i * stepseconds*1000);
      arr.push(idate.toISOString());
    }
    return arr;
  }, [now15Min])
 
    // initialize daily events object
    const [DailyEventsObj, setDailyEventsObj] = useState<DailyEventsObj>({ sundaily: [0], sundailydata: emptyBodyData, moondaily: [0], moondailydata: emptyBodyData, nearestnew: 0, nearestnewangle: 0, nearestfull: 0, nearestfullangle: 0, momentsarrayDetails: [0], sunmoonDetails: emptyBodiesDict });
  
    useEffect(() => {
      // initialize location variables. todo get the location(s) and MSL from the photo metadata
      const clockLatLong: number[] = [40.229,-83.2092];
      const clockMSL: number = 280;
      
      const fetchDailyEvents = async () => {
        try {
          const requestOptions = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ location: clockLatLong, elevation: clockMSL, currenttime: new Date(nowDaily), nowmoments_clockstrings: momentsarray_details }),
          };
          
        const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/awim/getevents`, requestOptions);
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`getevents failed (${response.status}): ${errText}`);
        }
        const data = await response.json();
        
        const sundaily_strings: string[] = data['sundaily'];
        const sundaily_ms: number[] = sundaily_strings.map(str => new Date(str).getTime());
        const sundailydata: BodyData = data['sundailydata']
        
        const moondaily_strings: string[] = data['moondaily'];
        const moondaily_ms: number[] = moondaily_strings.map(str => new Date(str).getTime());
        const moondailydata: BodyData = data['moondailydata']

        const newmoon_time: string = data['newmoon time'];
        const newmoon_angle: number = Math.round(data['newmoon angle'] * 100) / 100;

        const fullmoon_time: string = data['fullmoon time'];
        const fullmoon_angle: number = Math.round(data['fullmoon angle'] * 100) / 100;

        const sunmoonDetails: BodiesDict = data['sunmoon_details']

        setDailyEventsObj({
          sundaily: sundaily_ms,
          sundailydata: sundailydata,
          moondaily: moondaily_ms,
          moondailydata: moondailydata,
          nearestnew: new Date(newmoon_time).getTime(),
          nearestnewangle: newmoon_angle,
          nearestfull: new Date(fullmoon_time).getTime(),
          nearestfullangle: fullmoon_angle,
          momentsarrayDetails: momentsarray_details.map(d => Date.parse(d)),
          sunmoonDetails: sunmoonDetails,
        });
      } catch (error) {
        console.error("Error fetching daily events:", error);
      }
    };

    fetchDailyEvents();
  }, [nowDaily, momentsarray_details]);

  useEffect(() => {
    if (!showGlockenspielPicker || !hasClock || catalogLoaded) return;

    const controller = new AbortController();
    const clock = groupSlug ? { clock_slug: groupSlug } : { clock_id: groupId };
    setGlockenspielCatalog({ clockKey });

    async function loadOptions() {
      try {
        const entries = await Promise.all(glockenspielOptions.map(async ({ type }) => {
          const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/getimageslist/query`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...clock, group_slug: type, group_type: "glockenspiel", ...tagFilters, key_by: "photo_id" }),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`Glockenspiel photo lookup failed (${response.status})`);

          const { images } = await response.json() as { images?: ImagesSet };
          if (!images) throw new Error("The response did not include clock-scoped photos.");
          const playable = Object.entries(images).filter(([, photo]) => photo.imageUrl);
          return [type, playable.length ? Object.fromEntries(playable) : undefined] as const;
        }));
        if (!controller.signal.aborted) {
          setGlockenspielCatalog({ clockKey, images: Object.fromEntries(entries) });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("Error checking Glockenspielen for this clock:", error);
          setGlockenspielCatalog({ clockKey, error: true });
        }
      }
    }

    void loadOptions();
    return () => controller.abort();
  }, [showGlockenspielPicker, hasClock, catalogLoaded, clockKey, groupSlug, groupId, tagFilters]);

  useEffect(() => {
    if (!glockenspielType) return;

    const controller = new AbortController();
    const awimTag = Object.values(gsImagesSet)[0]?.awimTag;
    if (!awimTag) return;

    async function loadGlockenspiel() {
      try {
        setGlockenspielLoading(true);
        setGlockenspielError(null);

        const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/awim/glockenspiel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: glockenspielType, awimTag, currenttime: new Date(nowDaily).toISOString() }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`glockenspiel failed (${response.status}): ${await response.text()}`);

        const data = await response.json();
        if (!controller.signal.aborted) setGlockenspielMoments(data.momentsarray ?? []);
      } catch (error) {
        if (controller.signal.aborted) return;
        setGlockenspielError(error instanceof Error ? error.message : String(error));
        setGlockenspielMoments([]);
      } finally {
        if (!controller.signal.aborted) setGlockenspielLoading(false);
      }
    }

    void loadGlockenspiel();
    return () => controller.abort();
  }, [glockenspielType, gsImagesSet, nowDaily]);

  const { stage, error, photoIds, imagesSet, astroData, bodiesInImages } = useClockGalleryData(
    momentsarray_animation,
    groupQuery,
    MagRankAllMax,
    LatDecFilter
  );

  const gsPhotoIds = useMemo(() => Object.keys(gsImagesSet), [gsImagesSet]);
  const gsEnabled = glockenspielType !== null && glockenspielMoments.length > 0;
  const {
    stage: gsStage,
    error: gsError,
    astroData: gsAstroData,
    bodiesInImages: gsBodiesInImages,
  } = useClockGalleryData(
    glockenspielMoments,
    groupQuery,
    MagRankAllMax,
    LatDecFilter,
    { enabled: gsEnabled, imagesSetOverride: gsImagesSet }
  );

  const activePhotoIds = glockenspielType ? gsPhotoIds : photoIds;
  const activeImages = glockenspielType ? gsImagesSet : imagesSet;
  const setActiveIndex = glockenspielType ? setGsCurrentIndex : setCurrentIndex;
  const playableIndices = activePhotoIds.flatMap((id, index) => activeImages[id]?.imageUrl ? [index] : []);
  const canChangePhoto = (glockenspielType ? gsStage === "ready" && !glockenspielLoading && !glockenspielError : stage === "ready" && !error)
    && playableIndices.length > 1;
  const canRestartGlockenspiel = glockenspielType !== null && gsStage === "ready"
    && !gsError && !glockenspielLoading && !glockenspielError
    && glockenspielMoments.length > 0 && playableIndices.length > 0;

  function movePhoto(direction: -1 | 1) {
    if (!canChangePhoto) return;
    setActiveIndex((index) => {
      const position = playableIndices.findIndex((playableIndex) => playableIndex >= index);
      const current = Math.max(position, 0);
      return playableIndices[(current + direction + playableIndices.length) % playableIndices.length];
    });
  }

  function selectGlockenspiel(type: GlockenspielType | null) {
    setShowGlockenspielPicker(false);
    glockenspielPickerButton.current?.focus();
    if (type === glockenspielType) return;
    setSelectedGlockenspiel(type ? { clockKey, type } : null);
    setGlockenspielLoading(type !== null);
    setGlockenspielError(null);
    setGlockenspielMoments([]);
    setGsCurrentIndex(0);
  }

  function goToSection(section: "gallery" | "strings") {
    setShowGlockenspielPicker(false);
    const target = section === "gallery" ? galleryRef : stringsRef;
    if (isInstalled) {
      const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
      target.current?.scrollIntoView({ behavior, block: "start" });
    } else {
      setShowStrings(section === "strings");
      window.scrollTo(0, 0);
      window.requestAnimationFrame(() => target.current?.focus({ preventScroll: true }));
    }
  }

  async function toggleBrowserFullscreen() {
    setFullscreenError("");
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      setShowGlockenspielPicker(false);
      glockenspielPickerButton.current?.focus({ preventScroll: true });
    } catch {
      setFullscreenError("The browser couldn’t change full-screen mode.");
    }
  }

  let galleryContent;
  if (glockenspielType) {
    if (glockenspielLoading) {
      galleryContent = <p role="status">Loading glockenspiel…</p>;
    } else if (glockenspielError) {
      galleryContent = <p role="status">Glockenspiel error: {glockenspielError}</p>;
    } else if (!glockenspielMoments.length || !gsPhotoIds.length) {
      galleryContent = <p role="status">No glockenspiel data yet.</p>;
    } else {
      galleryContent = (
        <ClockGallery
          key={`glockenspiel-${glockenspielType}-${glockenspielRestartKey}`}
          stage={gsStage}
          error={gsError}
          MomentsArray={glockenspielMoments}
          photoIds={gsPhotoIds}
          imagesSet={gsImagesSet}
          astroData={gsAstroData}
          bodiesInImages={gsBodiesInImages}
          MagRankAllMax={MagRankAllMax}
          RepeatLimit={RepeatLimit}
          frameDuration={glockenspielFrameDurations[glockenspielType]}
          currentIndex={gsCurrentIndex}
          setCurrentIndex={setGsCurrentIndex}
          mode="step"
        />
      );
    }
  } else {
    galleryContent = (
      <ClockGallery
        key={groupSlug ?? groupId ?? "gallery"}
        stage={stage}
        error={error}
        MomentsArray={momentsarray_animation}
        photoIds={photoIds}
        imagesSet={imagesSet}
        astroData={astroData}
        bodiesInImages={bodiesInImages}
        MagRankAllMax={MagRankAllMax}
        RepeatLimit={RepeatLimit}
        frameDuration={frameDuration}
        currentIndex={currentIndex}
        setCurrentIndex={setCurrentIndex}
        showIntro={!isInstalled && !galleryIntroSeen}
        onIntroComplete={completeGalleryIntro}
      />
    );
  }

  return (
    <main className={isInstalled ? "clock-app-installed" : "clock-app"}>
      {(isInstalled || !showStrings) && (
        <section
          ref={galleryRef}
          className="clock-app-gallery"
          tabIndex={-1}
          aria-label="Clock Gallery"
          style={{ "--foreground-opacity": foregroundOpacity / 100 } as CSSProperties}
        >
          {galleryContent}
          <GalleryControls
            opacity={foregroundOpacity}
            onOpacityChange={setForegroundOpacity}
            onPrevious={() => movePhoto(-1)}
            onNext={() => movePhoto(1)}
            canChangePhoto={canChangePhoto}
          />
          <div className="clock-gallery-options" onKeyDown={(event) => {
            if (event.key === "Escape" && showGlockenspielPicker) {
              setShowGlockenspielPicker(false);
              glockenspielPickerButton.current?.focus();
            }
          }}>
            <button
              ref={glockenspielPickerButton}
              type="button"
              className="clock-icon-button clock-glockenspiel-toggle"
              aria-label="Gallery and Glockenspielen options"
              aria-expanded={showGlockenspielPicker}
              aria-controls="clock-glockenspiel-options"
              onClick={() => setShowGlockenspielPicker((open) => !open)}
            >
              <span className={`clock-chevron clock-chevron--${showGlockenspielPicker ? "right" : "left"}`} aria-hidden="true" />
            </button>
            <div className="glockenspiel-picker" id="clock-glockenspiel-options" hidden={!showGlockenspielPicker}>
              {!isInstalled && (
                <p className="clock-fullscreen-shortcut"><kbd>{fullscreenShortcut}</kbd> for full screen</p>
              )}
              <div className="clock-menu-fullscreen">
                <h2>Full screen</h2>
                {isInstalled || installComplete ? (
                  <p>{isInstalled ? "This clock is running as an app." : "This clock was installed. Open it from its app icon."}</p>
                ) : showInstallButton ? (
                  <button type="button" className="glockenspiel-option clock-menu-install" aria-disabled={isInstalling} onClick={install}>
                    Click here for full screen
                  </button>
                ) : (
                  <p role="status">
                    {!installEnabled ? "Use a clock’s public link to install it."
                      : manifestStatus === "checking" ? "Checking whether this clock can be installed…"
                      : manifestStatus === "unavailable" ? "The clock’s install details couldn’t be loaded."
                      : "The browser hasn’t offered installation. If the clock is already installed, open it from its app icon."}
                  </p>
                )}
                {!isInstalled && (browserFullscreen || (!showInstallButton && document.fullscreenEnabled)) && (
                  <button type="button" className="glockenspiel-option" onClick={toggleBrowserFullscreen}>
                    {browserFullscreen ? "Exit browser full screen" : "View full screen in this tab"}
                  </button>
                )}
                {!installComplete && installStatus && <p role="status">{installStatus}</p>}
                {fullscreenError && <p role="status">{fullscreenError}</p>}
              </div>
              <button type="button" className="glockenspiel-option" aria-pressed={!glockenspielType} onClick={() => selectGlockenspiel(null)}>
                Clock Gallery
              </button>
              <h2 className="glockenspiel-heading" id="clock-glockenspiel-heading">Glockenspielen</h2>
              <div className="glockenspiel-choices" role="group" aria-labelledby="clock-glockenspiel-heading">
                {availableGlockenspielen.length === 0 && (
                  <p className="glockenspiel-status" role="status">
                    {catalog?.error ? "Couldn’t check this clock."
                      : !hasClock || catalogLoaded ? "None for this clock."
                      : "Checking this clock…"}
                  </p>
                )}
                {availableGlockenspielen.map((option) => (
                  <button
                    key={option.type}
                    type="button"
                    className="glockenspiel-option"
                    aria-pressed={glockenspielType === option.type}
                    onClick={() => selectGlockenspiel(option.type)}
                  >
                    <span>{option.label}</span>
                    <small>{option.detail}</small>
                  </button>
                ))}
                {canRestartGlockenspiel && (
                  <button type="button" className="glockenspiel-option" onClick={() => {
                    setGlockenspielRestartKey((key) => key + 1);
                    setShowGlockenspielPicker(false);
                    glockenspielPickerButton.current?.focus();
                  }}>
                    Restart Glockenspiel
                  </button>
                )}
              </div>
            </div>
          </div>
          <ClockSectionButton direction="down" onClick={() => goToSection("strings")} />
        </section>
      )}
      {(isInstalled || showStrings) && (
        <section ref={stringsRef} className="clock-app-strings" tabIndex={-1} aria-label="Clock Strings">
          <ClockStrings deo={DailyEventsObj} addHours={addHours} />
          <ClockSectionButton direction="up" onClick={() => goToSection("gallery")} />
        </section>
      )}
      {!isInstalled && !browserFullscreen && !showGlockenspielPicker && installEnabled && (showInstallButton || installStatus) && (
        <aside className={`clock-install-offer${showInstallPanel ? " clock-install-offer--prominent" : ""}`} aria-label="Clock installation">
          {showInstallButton && (
            <button
              type="button"
              className="clock-install-button"
              title="Add an app icon that opens this clock full screen"
              aria-disabled={isInstalling}
              onClick={install}
            >
              Add full-screen clock
            </button>
          )}
          {showInstallPanel && (
            <p className="clock-install-mobile clock-install-help">
              Open this clock from its own icon in full-screen landscape.
            </p>
          )}
          {installStatus && <p className="clock-install-status" role="status">{installStatus}</p>}
          {!showInstallButton && !installComplete && installStatus && (
            <button type="button" className="clock-install-retry" onClick={() => window.location.reload()}>Reload and try again</button>
          )}
          {showInstallPanel && (
            <button type="button" className="clock-install-mobile clock-install-dismiss" onClick={() => setCompactInstall(true)}>
              Continue in browser
            </button>
          )}
        </aside>
      )}
    </main>
  );
}

export default App
