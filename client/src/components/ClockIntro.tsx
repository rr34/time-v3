import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { BodiesDict, ClockImage } from "../types/interfaces";
import { moonSVGPath } from "../utils/functions";
import type { ClockGalleryStage } from "../utils/useClockGalleryData";
import { useClockImage } from "./clockImageSizing";
import { bodyStyleMap, getSkyColorFromArtifae, radiusFromMagnitude } from "./clockScreenUtils";
import "./ClockIntro.css";

interface ClockIntroProps {
  stage: ClockGalleryStage;
  photo?: ClockImage;
  imageSrc: string;
  moments: string[];
  astroData: BodiesDict;
  bodies?: BodiesDict;
  MagRankAllMax: number;
  handoff: boolean;
  onHandoff: (ready: boolean) => void;
  onComplete: () => void;
}

const SCROLL_MS = 650;
const PLACEMENT_MS = 700;
const ROW_INTERVAL_MS = 85;
const SKY_START_MS = SCROLL_MS + PLACEMENT_MS + 2 * ROW_INTERVAL_MS;
const SKY_MS = SKY_START_MS + 450;
const FOREGROUND_MS = 450;
const HANDOFF_MS = 220;

function formatAngle(angle?: number) {
  return angle != null && Number.isFinite(angle) ? `${angle.toFixed(2)}°` : "—";
}

function ClockIntroData({ rows, sky }: { rows: [string, string][]; sky: boolean }) {
  if (!rows.length) return null;

  return (
    <div className={`clock-intro-data${sky ? " clock-intro-data--sky" : ""}`} aria-hidden="true">
      {[0, 1, 2].map((column) => {
        const columnRows = rows.filter((_, index) => index % 3 === column);
        const source = columnRows.length ? columnRows : rows;
        const scrollRows = Array.from({ length: Math.max(30, source.length) }, (_, index) => source[index % source.length]);

        return (
          <div className="clock-intro-data-column" key={column}>
            <div className="clock-intro-data-track">
              {[0, 1].map((copy) => (
                <div className="clock-intro-data-block" key={copy}>
                  {scrollRows.map(([name, value], index) => (
                    <div className="clock-intro-data-row" key={index}>
                      <span>{name}</span>
                      <span>{value}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Use a sparse set of placements to cue the ear without sonifying the entire catalog.
function playNotes(audio: AudioContext, notes: { when: number; pitch: number; pan: number }[]) {
  const mix = audio.createGain();
  mix.gain.value = 0.055;
  mix.connect(audio.destination);

  for (const { when, pitch, pan } of notes) {
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    const stereo = audio.createStereoPanner();
    tone.frequency.value = pitch;
    stereo.pan.value = pan;
    envelope.gain.setValueAtTime(0, when);
    envelope.gain.linearRampToValueAtTime(1, when + 0.008);
    envelope.gain.exponentialRampToValueAtTime(0.001, when + 0.15);
    tone.connect(envelope).connect(stereo).connect(mix);
    tone.start(when);
    tone.stop(when + 0.16);
  }

  return () => mix.disconnect();
}

function ClockIntro({ stage, photo, imageSrc, moments, astroData, bodies, MagRankAllMax, handoff, onHandoff, onComplete }: ClockIntroProps) {
  const [width, height] = photo?.awimTag?.["awim Ref Image Size in Pixels"] ?? [3, 2];
  const { artworkRef, displayUrl } = useClockImage(imageSrc, photo?.imageVariants, width, height);
  const [decodedUrl, setDecodedUrl] = useState("");
  const [assembledScene, setAssembledScene] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const audioRef = useRef<AudioContext | null>(null);
  const sequenceStarted = useRef(0);

  const sceneKey = stage === "ready" && imageSrc ? `${imageSrc}:${moments[0]}` : "";
  const assembled = Boolean(sceneKey && sceneKey === assembledScene);
  const foregroundReady = Boolean(assembled && displayUrl && decodedUrl === displayUrl);
  const skyColor = getSkyColorFromArtifae(astroData.sun?.artifaes?.[0] ?? -24);
  const fontSize = width / 48;

  const positions = useMemo(() => Object.entries(bodies ?? {}).flatMap(([id, body]) => {
    const x = body["pixelpos x"]?.[0];
    const y = body["pixelpos y"]?.[0];
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > width || y > height) {
      return [];
    }
    return [{ id, body, x, y }];
  }), [bodies, height, width]);

  const featured = useMemo(() => [...positions].sort((left, right) => {
    const rank = (body: (typeof positions)[number]["body"]) => {
      if (body.type === "moon") return -3;
      if (body.type === "sun") return -2;
      if (body.type === "planet") return -1;
      return body.MagRankAll ?? Infinity;
    };
    return rank(left.body) - rank(right.body);
  }).slice(0, 5), [positions]);
  const featuredOrder = useMemo(() => new Map(featured.map(({ id }, index) => [id, index])), [featured]);

  const requestRows = useMemo(() => {
    const tag = photo?.awimTag;
    const size = tag?.["awim Ref Image Size in Pixels"];
    const reference = tag?.["awim Ref Pixel"];
    const orientation = tag?.["awim Ref Pixel Azimuth Artifae"];
    const tilt = tag?.["awim Ref Tilt"];
    const rows: [string, string][] = [];
    if (size?.length === 2) rows.push(["Reference image", `${size[0]} × ${size[1]} px`]);
    if (reference?.length === 2) rows.push(["Reference pixel", `${reference[0]}, ${reference[1]} px`]);
    if (orientation?.length === 2) {
      rows.push(["Camera azimuth", formatAngle(orientation[0])], ["Camera artifae", formatAngle(orientation[1])]);
    }
    if (tilt != null) rows.push(["Camera tilt", formatAngle(tilt)]);
    const pixelModels = [
      ["X", tag?.["awim Pixels Model xpx_coeffs"]],
      ["Y", tag?.["awim Pixels Model ypx_coeffs"]],
    ] as const;
    for (const [axis, coefficients] of pixelModels) {
      coefficients?.forEach((value, index) => {
        if (Number.isFinite(value)) rows.push([`Lens ${axis} coefficient ${index + 1}`, value.toPrecision(5)]);
      });
    }
    moments.forEach((moment, index) => {
      rows.push([`Sky sample ${index + 1}`, moment.replace("T", " ").replace(/\.\d{3}Z$/, " UTC")]);
    });
    return rows;
  }, [moments, photo]);

  const skyRows = useMemo((): [string, string][] => Object.entries(astroData).slice(0, 90).map(([id, body]) => [
    body.ReadableName?.trim() || id,
    `${formatAngle(body.azimuths?.[0])} / ${formatAngle(body.artifaes?.[0])}`,
  ]), [astroData]);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const skipReducedMotion = () => {
      if (reducedMotion.matches) onComplete();
    };
    skipReducedMotion();
    reducedMotion.addEventListener("change", skipReducedMotion);
    return () => reducedMotion.removeEventListener("change", skipReducedMotion);
  }, [onComplete]);

  useEffect(() => {
    if (!sceneKey) return;
    sequenceStarted.current = performance.now();
    const timer = window.setTimeout(() => setAssembledScene(sceneKey), SKY_MS);
    return () => window.clearTimeout(timer);
  }, [sceneKey]);

  useEffect(() => {
    if (!foregroundReady || handoff) return;
    const timer = window.setTimeout(() => onHandoff(true), FOREGROUND_MS);
    return () => window.clearTimeout(timer);
  }, [foregroundReady, handoff, onHandoff]);

  useEffect(() => {
    if (!handoff) return;
    const timer = window.setTimeout(onComplete, HANDOFF_MS);
    return () => window.clearTimeout(timer);
  }, [handoff, onComplete]);

  useEffect(() => () => {
    const audio = audioRef.current;
    audioRef.current = null;
    if (audio) void audio.close();
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!sceneKey || !soundEnabled || !audio || audio.state !== "running") return;
    const elapsed = performance.now() - sequenceStarted.current;
    const notes = featured.flatMap(({ x }, index) => {
      const delay = SCROLL_MS + PLACEMENT_MS + index * ROW_INTERVAL_MS - elapsed;
      return delay < 0 ? [] : [{ when: audio.currentTime + delay / 1000, pitch: 380 + index * 75, pan: (x / width) * 2 - 1 }];
    });
    return playNotes(audio, notes);
  }, [sceneKey, soundEnabled, featured, width]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!foregroundReady || !soundEnabled || !audio || audio.state !== "running") return;
    return playNotes(audio, [
      { when: audio.currentTime + 0.16, pitch: 523.25, pan: -0.14 },
      { when: audio.currentTime + 0.22, pitch: 783.99, pan: 0.14 },
    ]);
  }, [foregroundReady, soundEnabled]);

  const toggleSound = async () => {
    if (soundEnabled) {
      setSoundEnabled(false);
      return;
    }
    try {
      const audio = audioRef.current ?? new AudioContext();
      audioRef.current = audio;
      await audio.resume();
      setSoundEnabled(true);
    } catch (error) {
      console.error("Clock intro sound unavailable:", error);
    }
  };

  let status = "Loading clock photographs…";
  if (stage === "sky") status = "Fitting the sky to the photographs…";
  if (sceneKey) status = "Mapping azimuth and artifae to image pixels";
  if (assembled) status = "Revealing the foreground…";

  return (
    <div
      className={`clock-intro aspect-container${handoff ? " clock-intro--handoff" : ""}${foregroundReady ? " clock-intro--foreground" : ""}`}
      style={{
        "--intro-scroll-ms": `${SCROLL_MS}ms`,
        "--intro-sky-start": `${SKY_START_MS}ms`,
        "--intro-foreground-ms": `${FOREGROUND_MS}ms`,
        "--intro-handoff-ms": `${HANDOFF_MS}ms`,
      } as CSSProperties}
    >
      <ClockIntroData key={sceneKey} rows={sceneKey && skyRows.length ? skyRows : requestRows} sky={Boolean(sceneKey)} />
      <div className="clock-intro-header">
        <h1>Time v3 <span>Astronomical Clock</span></h1>
        <p role="status">{status}</p>
      </div>
      <div ref={artworkRef} className="clock-artwork" style={{
        aspectRatio: `${width} / ${height}`,
        width: `min(100%, ${100 * width / height}dvh)`,
      }}>
        <svg key={sceneKey} className="celestial-overlay clock-intro-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          <rect
            className={sceneKey ? "clock-intro-sky" : undefined}
            width={width}
            height={height}
            fill={skyColor}
            opacity="0"
          />
          <g className={sceneKey ? "clock-intro-grid clock-intro-grid--assembling" : "clock-intro-grid"}>
            {[0.16, 0.33, 0.5, 0.67, 0.84].map((fraction) => (
              <path key={fraction} d={`M0 ${height * fraction}H${width} M${width * fraction} 0V${height}`} />
            ))}
          </g>
          {sceneKey && <>
            {positions.map(({ id, body, x, y }) => {
              const order = featuredOrder.get(id);
              const type = body.type;
              const style = bodyStyleMap[id] ?? bodyStyleMap[type];
              const rank = Number(body.MagRankAll);
              let fill = style?.fill ?? "white";
              if (type === "star" && !Number.isFinite(rank)) fill = "gray";
              if (type === "star" && rank > MagRankAllMax) fill = "lightblue";
              const radius = type === "star" ? radiusFromMagnitude(body.VisualMagnitude ?? 6) : (style?.radius ?? 3);
              const phaseIndex = Math.floor((body.phaseangles?.length ?? 0) / 2);
              return (
                <g key={id} transform={`translate(${x} ${y})`}>
                  <g className="clock-intro-object" style={{
                    animationDelay: `${order == null ? SKY_START_MS : SCROLL_MS + PLACEMENT_MS + order * ROW_INTERVAL_MS}ms`,
                  }}>
                    {id === "moon"
                      ? <path
                          d={moonSVGPath(body.phaseangles?.[phaseIndex] || 90, radius)}
                          fill={fill}
                          transform={`rotate(${-(body.brightsidedirections?.[phaseIndex] || 0)})`}
                        />
                      : <circle r={radius} fill={fill} />}
                  </g>
                </g>
              );
            })}
            {featured.map(({ id, body, x, y }, index) => {
              const rowX = width * 0.08;
              const rowY = height * 0.36 + fontSize * 1.6 * index;
              return (
                <g key={id} transform={`translate(${rowX} ${rowY})`}>
                  <g className="clock-intro-coordinate" style={{
                    "--target-x": `${x - rowX}px`,
                    "--target-y": `${y - rowY}px`,
                    animationDelay: `${SCROLL_MS + index * ROW_INTERVAL_MS}ms`,
                    animationDuration: `${PLACEMENT_MS}ms`,
                  } as CSSProperties}>
                    <circle r={fontSize * 0.15} />
                    <text className="clock-celestial-label" x={fontSize * 0.5} y={fontSize * 0.3} fontSize={fontSize}>
                      {body.ReadableName?.trim() || id} · {formatAngle(body.azimuths?.[0])} / {formatAngle(body.artifaes?.[0])} → {Math.round(x)}, {Math.round(y)} px
                    </text>
                  </g>
                </g>
              );
            })}
          </>}
        </svg>
        {displayUrl && <img
          key={displayUrl}
          src={displayUrl}
          className="clock-image clock-intro-photo"
          alt=""
          onLoad={(event) => {
            void event.currentTarget.decode().then(() => setDecodedUrl(displayUrl), onComplete);
          }}
          onError={onComplete}
        />}
      </div>
      <div className="clock-intro-controls">
        {typeof AudioContext !== "undefined" && (
          <button type="button" aria-pressed={soundEnabled} onClick={toggleSound}>Sound {soundEnabled ? "on" : "off"}</button>
        )}
        <button type="button" onClick={onComplete}>Skip intro</button>
      </div>
    </div>
  );
}

export default ClockIntro;
