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
  moment?: string;
  astroData: BodiesDict;
  bodies?: BodiesDict;
  MagRankAllMax: number;
  handoff: boolean;
  onHandoff: (ready: boolean) => void;
  onComplete: () => void;
}

const SCROLL_MS = 520;
const PLACEMENT_MS = 540;
const ROW_INTERVAL_MS = 85;
const SKY_MS = 1700;
const FOREGROUND_MS = 450;
const HANDOFF_MS = 220;

function formatAngle(angle?: number) {
  return angle != null && Number.isFinite(angle) ? `${angle.toFixed(2)}°` : "—";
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

function ClockIntro({ stage, photo, imageSrc, moment, astroData, bodies, MagRankAllMax, handoff, onHandoff, onComplete }: ClockIntroProps) {
  const [width, height] = photo?.awimTag?.["awim Ref Image Size in Pixels"] ?? [3, 2];
  const { artworkRef, displayUrl } = useClockImage(imageSrc, photo?.imageVariants, width, height);
  const [decodedUrl, setDecodedUrl] = useState("");
  const [assembledScene, setAssembledScene] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const audioRef = useRef<AudioContext | null>(null);
  const sequenceStarted = useRef(0);

  const sceneKey = stage === "ready" && imageSrc ? `${imageSrc}:${moment}` : "";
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

  const register = useMemo(() => Object.entries(astroData).slice(0, 16), [astroData]);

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
  if (stage === "sky") status = "Fitting the sky to the photograph…";
  if (sceneKey) status = "Mapping azimuth and artifae to image pixels";
  if (assembled) status = "Revealing the foreground…";

  return (
    <div
      className={`clock-intro aspect-container${handoff ? " clock-intro--handoff" : ""}${foregroundReady ? " clock-intro--foreground" : ""}`}
      style={{ "--intro-foreground-ms": `${FOREGROUND_MS}ms`, "--intro-handoff-ms": `${HANDOFF_MS}ms` } as CSSProperties}
    >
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
            <svg x={width * 0.08} y={height * 0.25} width={width * 0.84} height={height * 0.32}>
              <g className="clock-intro-register" fontSize={fontSize * 0.85}>
                {register.map(([id, body], index) => (
                  <text key={id} y={fontSize * (index + 1) * 1.4}>
                    {body.ReadableName?.trim() || id} · {formatAngle(body.azimuths?.[0])} / {formatAngle(body.artifaes?.[0])}
                  </text>
                ))}
              </g>
            </svg>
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
                    animationDelay: `${order == null ? 1240 : SCROLL_MS + PLACEMENT_MS + order * ROW_INTERVAL_MS}ms`,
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
                    <text x={fontSize * 0.5} y={fontSize * 0.3} fontSize={fontSize}>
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
