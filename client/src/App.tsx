import { useCallback, useMemo, useRef, useState } from "react";
import { useEffect } from "react";
import type { CSSProperties } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import './App.css';
import ClockStrings from "./components/ClockStrings";
import ClockGallery from './components/ClockGallery';
import ClockSceneExport from "./components/ClockSceneExport";
import ClockDirectory from "./components/ClockDirectory";
import { ClockSectionButton, CopyClockLink, GalleryControls } from "./components/ClockControls";
import { hourMarkSolarSystemBodies, hourMarkStars } from "./components/clockScreenUtils";
import { useClockGalleryData } from "./utils/useClockGalleryData";
import { DailyEventsObj, ImagesSet } from "./types/interfaces";
import { useIntervalTimestamp } from "./utils/functions";
import { clockAppPath, sceneExportParam, useClockInstall } from "./clockApp";

// The nightly sky cache uses 3-minute UTC steps. stepsPerSample is a stride on
// that grid, and stepSeconds is playback time per sample in the gallery.
const galleryCacheStepMs = 3 * 60 * 1000;
const galleryPresets = {
  oneHour: { cacheStepsBefore: 10, momentsCount: 21, stepsPerSample: 1, stepSeconds: 1 },
  sixHours: { cacheStepsBefore: 20, momentsCount: 31, stepsPerSample: 4, stepSeconds: 2 / 3 },
} as const;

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
  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  const groupSlug = (searchParams.get("clock") ?? searchParams.get("group_slug"))?.trim() || null;
  const parsedGroupId = Number(searchParams.get("group_id"));
  const explicitGroupId = Number.isFinite(parsedGroupId) && parsedGroupId > 0 ? parsedGroupId : null;
  const tagsIncludeParam = searchParams.get("tagsinclude");
  const tagsExcludeParam = searchParams.get("tagsexclude");
  const tagFilters = useMemo(() => ({
    TagsInclude: (tagsIncludeParam ?? "").split(",").map(tag => tag.trim()).filter(Boolean),
    TagsExclude: (tagsExcludeParam ?? "").split(",").map(tag => tag.trim()).filter(Boolean),
  }), [tagsIncludeParam, tagsExcludeParam]);
  const hasTagFilters = tagFilters.TagsInclude.length > 0 || tagFilters.TagsExclude.length > 0;

  if (pathname === "/" && !groupSlug && explicitGroupId === null && !hasTagFilters) {
    return <ClockDirectory />;
  }

  return <ClockView groupSlug={groupSlug} groupId={explicitGroupId ?? (hasTagFilters ? null : 1)} tagFilters={tagFilters} />;
}

interface ClockViewProps {
  groupSlug: string | null;
  groupId: number | null;
  tagFilters: { TagsInclude: string[]; TagsExclude: string[] };
}

function ClockView({ groupSlug, groupId, tagFilters }: ClockViewProps) {
  
  const [foregroundOpacity, setForegroundOpacity] = useState(70);
  const [highContrast, setHighContrast] = useState(false);
  const [sixHourView, setSixHourView] = useState(false);
  const [hourMarkSelection, setHourMarkSelection] = useState("");
  const [showStrings, setShowStrings] = useState(false);
  const [showGlockenspielPicker, setShowGlockenspielPicker] = useState(false);
  const [compactInstall, setCompactInstall] = useState(false);
  const [browserFullscreen, setBrowserFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const [fullscreenError, setFullscreenError] = useState("");
  const galleryRef = useRef<HTMLElement>(null);
  const stringsRef = useRef<HTMLElement>(null);
  const glockenspielPickerButton = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const menuScrollRef = useRef<HTMLDivElement>(null);
  const menuContentRef = useRef<HTMLDivElement>(null);
  const [menuScrollCue, setMenuScrollCue] = useState<"more" | "top" | null>(null);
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
  const MagRankAllMaxParam = searchParams.get("magrankallmax");
  const RepeatLimitParam = searchParams.get("frameduration");
  const frameDurationParam = searchParams.get("frameduration");
  const addHoursParam = searchParams.get("addhours");
  const showSceneExport = searchParams.get(sceneExportParam) === "1";
  
  const installPath = clockAppPath(groupSlug);
  const isInstallPage = pathname === installPath;
  const isInstalled = window.matchMedia("(display-mode: standalone)").matches
    || (isInstallPage && !browserFullscreen && window.matchMedia("(display-mode: fullscreen)").matches);
  const installEnabled = isInstallPage || (pathname === "/" && Boolean(groupSlug));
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

  useEffect(() => {
    const panel = menuPanelRef.current;
    const scrollArea = menuScrollRef.current;
    const content = menuContentRef.current;
    if (!showGlockenspielPicker || !panel || !scrollArea || !content) return;

    const updateScrollCue = () => {
      // Compare against the whole panel so the button itself can't cause overflow.
      if (scrollArea.scrollHeight <= panel.clientHeight + 1) {
        setMenuScrollCue(null);
      } else {
        const remaining = scrollArea.scrollHeight - scrollArea.clientHeight - scrollArea.scrollTop;
        setMenuScrollCue(remaining > 1 ? "more" : "top");
      }
    };
    const observer = new ResizeObserver(updateScrollCue);
    observer.observe(scrollArea);
    observer.observe(content);
    scrollArea.addEventListener("scroll", updateScrollCue, { passive: true });
    updateScrollCue();
    return () => {
      observer.disconnect();
      scrollArea.removeEventListener("scroll", updateScrollCue);
    };
  }, [showGlockenspielPicker]);

  function scrollClockMenu() {
    const scrollArea = menuScrollRef.current;
    if (!scrollArea) return;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    const top = menuScrollCue === "top" ? 0 : scrollArea.scrollTop + Math.max(1, scrollArea.clientHeight - 32);
    scrollArea.scrollTo({ top, behavior });
  }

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
  const galleryPreset = sixHourView ? galleryPresets.sixHours : galleryPresets.oneHour;
  const frameDuration = frameDurationParam ? Number(frameDurationParam) : galleryPreset.stepSeconds;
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
    const { cacheStepsBefore, momentsCount, stepsPerSample } = galleryPreset;
    const center = Math.round(now15Min / galleryCacheStepMs) * galleryCacheStepMs;
    const firstMoment = center - cacheStepsBefore * galleryCacheStepMs;
    const sampleStepMs = stepsPerSample * galleryCacheStepMs;
    return Array.from({ length: momentsCount }, (_, index) =>
      new Date(firstMoment + index * sampleStepMs).toISOString()
    );
  }, [now15Min, galleryPreset]);
 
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

  const { stage, error, photoIds, imagesSet, astroData, bodiesInImages, loadedMoments } = useClockGalleryData(
    momentsarray_animation,
    groupQuery,
    MagRankAllMax,
    LatDecFilter
  );
  const galleryStage = stage === "ready" && !error && photoIds.length > 0 && loadedMoments !== momentsarray_animation
    ? "sky" : stage;
  const rankedHourMarkStars = useMemo(() => hourMarkStars
    .map((star) => {
      const body = astroData[star.key];
      const rank = body?.MagRankAll ?? star.rank;
      const label = star.useConstellationLabel
        ? `α ${body?.ConstellationFullName?.trim() || star.name}`
        : rank == null ? star.name : `${rank}. ${star.name}`;
      return { key: star.key, rank, label };
    })
    .sort((first, second) => (first.rank ?? Number.MAX_SAFE_INTEGER) - (second.rank ?? Number.MAX_SAFE_INTEGER)),
  [astroData]);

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
  const activeIndex = glockenspielType ? gsCurrentIndex : currentIndex;
  const playableIndex = playableIndices.find((index) => index >= activeIndex % activePhotoIds.length) ?? playableIndices[0];
  const activePhoto = activeImages[activePhotoIds[playableIndex]];
  const photoCoordinates = activePhoto?.awimTag["awim Location Coordinates"];
  const townSquare = activePhoto?.townSquare;
  const [latitude, longitude] = townSquare?.latitude != null && townSquare.longitude != null
    ? [townSquare.latitude, townSquare.longitude]
    : photoCoordinates ?? [];
  const photoElevation = activePhoto?.awimTag["awim Location MSL"];
  const elevation = typeof photoElevation === "number" && Number.isFinite(photoElevation) && photoElevation !== -999.9
    ? photoElevation : 0;
  const validLocation = typeof latitude === "number" && Math.abs(latitude) <= 90
    && typeof longitude === "number" && Math.abs(longitude) <= 180;
  const locationKey = validLocation ? JSON.stringify([latitude, longitude, elevation]) : null;
  const [dailyEvents, setDailyEvents] = useState<{ locationKey: string; data: DailyEventsObj | null } | null>(null);
  const sceneSource = showSceneExport && hasClock && !glockenspielType && galleryStage === "ready" && !error
    && loadedMoments === momentsarray_animation && (isInstalled || galleryIntroSeen)
    && activePhoto?.imageUrl && townSquare?.name && dailyEvents?.locationKey === locationKey && dailyEvents.data
    ? {
      clock: groupSlug, groupId, photoId: activePhoto.photoId, imageUrl: activePhoto.imageUrl,
      moments: loadedMoments, location: townSquare.name, sunTimes: dailyEvents.data.sundaily, addHours,
    }
    : null;

  useEffect(() => {
    if (locationKey === null) return;
    const controller = new AbortController();

    async function fetchDailyEvents(key: string) {
      try {
        const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/awim/getevents`, {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            location: [latitude, longitude],
            elevation,
            currenttime: new Date(nowDaily),
            nowmoments_clockstrings: momentsarray_details,
          }),
        });
        if (!response.ok) throw new Error(`getevents failed (${response.status}): ${await response.text()}`);
        const data = await response.json();
        if (controller.signal.aborted) return;
        setDailyEvents({
          locationKey: key,
          data: {
            sundaily: data.sundaily.map(Date.parse),
            sundailydata: data.sundailydata,
            moondaily: data.moondaily.map(Date.parse),
            moondailydata: data.moondailydata,
            nearestnew: Date.parse(data["newmoon time"]),
            nearestnewangle: Math.round(data["newmoon angle"] * 100) / 100,
            nearestfull: Date.parse(data["fullmoon time"]),
            nearestfullangle: Math.round(data["fullmoon angle"] * 100) / 100,
            momentsarrayDetails: momentsarray_details.map(Date.parse),
            sunmoonDetails: data.sunmoon_details,
          },
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Error fetching daily events:", error);
        setDailyEvents({ locationKey: key, data: null });
      }
    }

    void fetchDailyEvents(locationKey);
    return () => controller.abort();
  }, [locationKey, latitude, longitude, elevation, nowDaily, momentsarray_details]);

  const canChangePhoto = (glockenspielType ? gsStage === "ready" && !glockenspielLoading && !glockenspielError : galleryStage === "ready" && !error)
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
        stage={galleryStage}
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
        hourMarkSelection={hourMarkSelection}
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
          className={`clock-app-gallery${highContrast ? " clock-app-gallery--high-contrast" : ""}`}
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
              className="clock-icon-button clock-menu-toggle"
              aria-label="Clock options"
              aria-expanded={showGlockenspielPicker}
              aria-controls="clock-glockenspiel-options"
              onClick={() => setShowGlockenspielPicker((open) => !open)}
            >
              <span className="clock-menu-dots" aria-hidden="true" />
            </button>
            <div ref={menuPanelRef} className="glockenspiel-picker" id="clock-glockenspiel-options" hidden={!showGlockenspielPicker}>
              <div ref={menuScrollRef} className="clock-menu-scroll" role="region" aria-label="Clock menu items"
                tabIndex={menuScrollCue ? 0 : -1}>
                <div ref={menuContentRef} className="clock-menu-content">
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
                        {!installEnabled ? "Use a clock’s direct link to install it."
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
                  <button type="button" className="glockenspiel-option clock-label-contrast" aria-pressed={highContrast}
                    onClick={() => setHighContrast((enabled) => !enabled)}>
                    High-contrast labels <small aria-hidden="true">{highContrast ? "On" : "Off"}</small>
                  </button>
                  {showSceneExport && hasClock && !glockenspielType && (
                    <ClockSceneExport ready={Boolean(sceneSource)} getSource={() => sceneSource} gallery={() => galleryRef.current} />
                  )}
                  <button type="button" className="glockenspiel-option" aria-pressed={!glockenspielType} onClick={() => selectGlockenspiel(null)}>
                    Clock Gallery
                  </button>
                  {!glockenspielType && (
                    <>
                      <button type="button" className="glockenspiel-option clock-menu-switch" role="switch"
                        aria-checked={sixHourView} onClick={() => {
                          setSixHourView((enabled) => !enabled);
                          selectGlockenspiel(null);
                        }}>
                        Six-hour view <span className="clock-switch-track" aria-hidden="true" />
                      </button>
                      <label className="glockenspiel-option clock-hour-mark-select">
                        Celestial hour marks
                        <select value={hourMarkSelection} onChange={(event) => setHourMarkSelection(event.target.value)}>
                          <option value="">None</option>
                          {hourMarkSolarSystemBodies.map(({ key, name }) => <option key={key} value={key}>{name}</option>)}
                          {rankedHourMarkStars.map(({ key, label }) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                          <option value="all">All</option>
                        </select>
                      </label>
                    </>
                  )}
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
                  {showGlockenspielPicker && <CopyClockLink />}
                  {!isInstalled && <Link className="glockenspiel-option clock-directory-link" to="/">Browse time v3 clocks</Link>}
                </div>
              </div>
              {menuScrollCue && (
                <button type="button" className="clock-menu-scroll-button" onClick={scrollClockMenu}>
                  {menuScrollCue === "more" ? "More options" : "Back to top"}
                  <span aria-hidden="true">{menuScrollCue === "more" ? "↓" : "↑"}</span>
                </button>
              )}
            </div>
          </div>
          <ClockSectionButton direction="down" onClick={() => goToSection("strings")} />
        </section>
      )}
      {(isInstalled || showStrings) && (
        <section ref={stringsRef} className="clock-app-strings" tabIndex={-1} aria-label="Clock Strings">
          {locationKey === null ? (
            <p role="status">{stage === "ready" ? "Clock location unavailable." : "Loading clock location…"}</p>
          ) : dailyEvents?.locationKey === locationKey ? (
            dailyEvents.data
              ? <ClockStrings deo={dailyEvents.data} addHours={addHours} locationName={townSquare?.name} />
              : <p role="status">Clock strings couldn’t be loaded.</p>
          ) : (
            <p role="status">Loading clock strings…</p>
          )}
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
