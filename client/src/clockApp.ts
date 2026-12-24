import { useEffect, useRef, useState } from "react";

interface ClockInstallPrompt extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function clockAppPath(clock: string | null) {
  return clock ? `/clock-app/clock-${encodeURIComponent(clock)}/` : "/clock-app/home/";
}

export function useClockInstall(clock: string | null, enabled: boolean) {
  const deferredPrompt = useRef<ClockInstallPrompt | null>(null);
  const installing = useRef(false);
  const [promptReady, setPromptReady] = useState(false);
  const [nativeReady, setNativeReady] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [status, setStatus] = useState("");
  const browser = navigator as Navigator & { install?: () => Promise<unknown> };
  const manifestHref = clock
    ? `/api/clock-app.webmanifest?${new URLSearchParams({ clock })}`
    : "/api/clock-app.webmanifest";

  useEffect(() => {
    if (!enabled) return;

    const onPrompt = (event: Event) => {
      event.preventDefault();
      deferredPrompt.current = event as ClockInstallPrompt;
      setPromptReady(true);
    };
    const onInstalled = () => {
      deferredPrompt.current = null;
      setPromptReady(false);
      setInstalled(true);
      setStatus("Clock installed.");
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);

    const manifest = document.createElement("link");
    manifest.rel = "manifest";
    manifest.href = manifestHref;
    document.head.append(manifest);

    const controller = new AbortController();
    if (window.isSecureContext && typeof browser.install === "function") {
      // The Web Install API can be present before the manifest is available.
      void fetch(manifestHref, { signal: controller.signal })
        .then((response) => response.ok && response.headers.get("content-type")?.startsWith("application/manifest+json"))
        .then((available) => {
          if (available && !controller.signal.aborted) setNativeReady(true);
        })
        .catch(() => undefined);
    }

    return () => {
      controller.abort();
      manifest.remove();
      deferredPrompt.current = null;
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [browser, enabled, manifestHref]);

  async function install() {
    if (installing.current) return;
    const prompt = deferredPrompt.current;
    if (!prompt && !(nativeReady && browser.install)) return;

    installing.current = true;
    setStatus("");
    try {
      if (prompt) {
        deferredPrompt.current = null;
        setPromptReady(false);
        if ((await prompt.prompt()).outcome === "dismissed") return;
        setStatus("Clock installed.");
      } else {
        await browser.install?.();
        setStatus("Clock ready to open.");
      }
      setInstalled(true);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setStatus("Chrome couldn’t start the installation.");
      }
    } finally {
      installing.current = false;
    }
  }

  return { canInstall: enabled && !installed && (promptReady || nativeReady), install, status };
}
