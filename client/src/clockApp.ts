export function clockAppPath(clock: string | null) {
  return clock ? `/clock-app/clock-${encodeURIComponent(clock)}/` : "/clock-app/home/";
}

export function addClockAppManifest() {
  const params = new URLSearchParams(window.location.search);
  const clock = params.get("clock")?.trim() || null;
  if (window.location.pathname !== clockAppPath(clock)) return;

  const manifest = document.createElement("link");
  manifest.rel = "manifest";
  manifest.href = clock
    ? `/api/clock-app.webmanifest?${new URLSearchParams({ clock })}`
    : "/api/clock-app.webmanifest";
  document.head.append(manifest);
}
