import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FormEvent } from "react";
import { captureClockStrings } from "./ClockStrings";
import type { DailyEventsObj } from "../types/interfaces";
import { clockStringsTimestamp } from "../utils/functions";

interface SkyElement {
  tag: string;
  attributes: [string, string][];
  children: SkyElement[];
  text: string;
}

function captureSkyElement(element: Element): SkyElement {
  const attributes: [string, string][] = Array.from(
    element.attributes, ({ name, value }) => [name, value],
  );
  if (element.matches(".clock-app-gallery--high-contrast .clock-celestial-label")) {
    const style = getComputedStyle(element);
    const contrastAttrs = ["fill", "stroke", "stroke-width", "stroke-linejoin", "paint-order"];
    for (const name of contrastAttrs) {
      const existing = attributes.find((attribute) => attribute[0] === name);
      if (existing) existing[1] = style.getPropertyValue(name);
      else attributes.push([name, style.getPropertyValue(name)]);
    }
  }
  return {
    tag: element.localName,
    attributes,
    children: Array.from(element.children, captureSkyElement),
    text: element.localName === "text" ? element.textContent ?? "" : "",
  };
}

interface SceneSource {
  clock: string | null;
  groupId: number | null;
  photoId: number;
  imageUrl: string;
  moments: string[];
  location: string;
  dailyEvents: DailyEventsObj;
  addHours: number;
}

interface SceneCapture extends Omit<SceneSource, "dailyEvents" | "addHours"> {
  requestId: string;
  industrialMomentUtc: string;
  sunTimes: string[];
  clockStringsText: string;
  width: number;
  height: number;
  durationSeconds: number;
  imageOpacity: number;
  skyElements: SkyElement[];
}

interface ClockSceneExportProps {
  getSource: () => SceneSource | null;
  gallery: () => HTMLElement | null;
  ready: boolean;
}

function captureScene({ dailyEvents, addHours, ...source }: SceneSource, gallery: HTMLElement | null): SceneCapture {
  const sunTimes = dailyEvents.sundaily;
  const industrialMoment = clockStringsTimestamp(Date.now(), addHours);
  const overlay = gallery?.querySelector<SVGSVGElement>(".clock-gallery .celestial-overlay");
  const image = gallery?.querySelector<HTMLImageElement>(".clock-gallery .clock-image");
  const duration = overlay?.querySelector("rect > animate")?.getAttribute("dur");
  if (!overlay || !image || !duration?.endsWith("s")) {
    throw new Error("Wait for the clock view to finish loading.");
  }
  if (!Number.isFinite(industrialMoment) || sunTimes.some((time) => !Number.isFinite(time))
    || !sunTimes.some((time) => time <= industrialMoment) || !sunTimes.some((time) => time > industrialMoment)) {
    throw new Error("The Sun clock strings are unavailable for this moment.");
  }
  const { width, height } = overlay.viewBox.baseVal;
  return {
    ...source,
    requestId: crypto.randomUUID(),
    industrialMomentUtc: new Date(industrialMoment).toISOString(),
    clockStringsText: captureClockStrings(dailyEvents, industrialMoment, source.location),
    sunTimes: sunTimes.map((time) => new Date(time).toISOString()),
    width,
    height,
    durationSeconds: Number(duration.slice(0, -1)),
    imageOpacity: Number(getComputedStyle(image).opacity),
    skyElements: Array.from(overlay.children, captureSkyElement),
  };
}

function encodePassphrase(passphrase: string) {
  const bytes = new TextEncoder().encode(passphrase);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  const encoded = btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
  return `passphrase.${encoded}`;
}

export default function ClockSceneExport({ getSource, gallery, ready }: ClockSceneExportProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const capture = useRef<SceneCapture | null>(null);
  const savedKey = useRef("");
  const inFlight = useRef(false);
  const [exportKey, setExportKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function save(key: string) {
    if (!capture.current || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/v1/clock-scenes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${encodePassphrase(key)}` },
        body: JSON.stringify(capture.current),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The scene couldn’t be saved.");
      capture.current = null;
      savedKey.current = key;
      setExportKey("");
      dialog.current?.close();
      setStatus(`Scene ${result.sceneId} saved to the Agent library.`);
    } catch (failure) {
      if (!dialog.current?.open) dialog.current?.showModal();
      setError(failure instanceof Error ? failure.message : "The scene couldn’t be saved.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function sendScene() {
    const source = getSource();
    if (!source || inFlight.current) return;
    setStatus("");
    setError("");
    try {
      capture.current = captureScene(source, gallery());
    } catch (failure) {
      setStatus(failure instanceof Error ? failure.message : "The scene couldn’t be captured.");
      return;
    }
    if (savedKey.current) void save(savedKey.current);
    else dialog.current?.showModal();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(exportKey);
  }

  return (
    <>
      <button ref={action} type="button" className="glockenspiel-option" disabled={!ready || busy} onClick={sendScene}>
        {busy ? "Saving scene…" : "Send scene to Agent"}
      </button>
      {status && <p className="glockenspiel-status" role="status">{status}</p>}
      {createPortal(
        <dialog ref={dialog} className="clock-scene-export-dialog" aria-labelledby="clock-scene-export-title"
          onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
          onCancel={(event) => { if (busy) event.preventDefault(); }}
          onClose={() => { setExportKey(""); action.current?.focus(); }}>
          <form onSubmit={submit}>
            <h2 id="clock-scene-export-title">Send scene to Agent</h2>
            <label>
              Scene export passphrase
              <input type="password" required autoComplete="off" value={exportKey}
                onChange={(event) => setExportKey(event.target.value)} disabled={busy} />
            </label>
            {error && <p role="alert">{error}</p>}
            <div className="clock-scene-export-actions">
              <button type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
              <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save scene"}</button>
            </div>
          </form>
        </dialog>, document.body,
      )}
    </>
  );
}
