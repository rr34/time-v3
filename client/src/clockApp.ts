import { useEffect, useRef, useState } from "react";

interface ClockInstallPrompt extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

const sceneExportParam = "sceneexport";
const legacySceneExportParam = "sceneExport";

export function isSceneExportEnabled(params: URLSearchParams) {
  return (params.get(sceneExportParam) ?? params.get(legacySceneExportParam)) === "1";
}

export function clockAppPath(clock: string | null) {
  return clock ? `/clock-app/clock-${encodeURIComponent(clock)}/` : "/clock-app/home/";
}

export function clockShareUrl(href: string) {
  const url = new URL(href);
  if (url.searchParams.has(sceneExportParam)) url.searchParams.delete(sceneExportParam);
  if (url.searchParams.has(legacySceneExportParam)) url.searchParams.delete(legacySceneExportParam);
  const legacyLauncher = url.pathname === clockAppPath(null) && !url.searchParams.has("clock");
  if (url.pathname.startsWith("/clock-app/") && !legacyLauncher) url.pathname = "/";
  return url.href;
}

export function useClockInstall(clock: string | null, enabled: boolean) {
  const deferredPrompt = useRef<ClockInstallPrompt | null>(null);
  const installing = useRef(false);
  const [promptReady, setPromptReady] = useState(false);
  const [manifestStatus, setManifestStatus] = useState<"checking" | "available" | "unavailable">("checking");
  const [installed, setInstalled] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [status, setStatus] = useState("");
  const browser = navigator as Navigator & { install?: () => Promise<unknown> };
  const hasWebInstall = window.isSecureContext && typeof browser.install === "function";
  const nativeReady = hasWebInstall && manifestStatus === "available";
  const manifestHref = clock
    ? `/api/clock-app.webmanifest?${new URLSearchParams({ clock })}`
    : "/api/clock-app.webmanifest";

  useEffect(() => {
    if (!enabled) return;

    setPromptReady(false);
    setManifestStatus("checking");
    setInstalled(false);
    setStatus("");
    const onPrompt = (event: Event) => {
      event.preventDefault();
      deferredPrompt.current = event as ClockInstallPrompt;
      setInstalled(false);
      setStatus("");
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
    const checkManifest = () => {
      void fetch(manifestHref, { signal: controller.signal })
        .then((response) => response.ok && response.headers.get("content-type")?.startsWith("application/manifest+json"))
        .then((available) => {
          if (!controller.signal.aborted) setManifestStatus(available ? "available" : "unavailable");
        })
        .catch(() => {
          if (!controller.signal.aborted) setManifestStatus("unavailable");
        });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      // The app can be removed while the browser tab is in the background.
      if (hasWebInstall) {
        setInstalled(false);
        setStatus("");
      }
      checkManifest();
    };
    checkManifest();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      controller.abort();
      manifest.remove();
      deferredPrompt.current = null;
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, hasWebInstall, manifestHref]);

  async function install() {
    if (installing.current) return;
    const prompt = deferredPrompt.current;
    const webInstall = nativeReady ? browser.install : undefined;
    if (!prompt && !webInstall) return;

    installing.current = true;
    setIsInstalling(true);
    setStatus("");
    try {
      if (prompt) {
        deferredPrompt.current = null;
        setPromptReady(false);
        if ((await prompt.prompt()).outcome === "dismissed") {
          setStatus("Installation canceled.");
          return;
        }
        setStatus("Installation confirmed.");
      } else if (webInstall) {
        await webInstall.call(browser);
        setStatus("Clock ready to open.");
      }
      setInstalled(true);
    } catch (error) {
      setStatus(error instanceof DOMException && error.name === "AbortError"
        ? "Installation didn’t complete."
        : "The browser couldn’t start the installation.");
    } finally {
      installing.current = false;
      setIsInstalling(false);
    }
  }

  return { canInstall: enabled && !installed && (promptReady || nativeReady), install, installed, isInstalling, manifestStatus, status };
}
