import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import "./ClockDirectory.css";

interface TownSquare {
  locationId: number;
  name: string;
  clocks: { groupId: number; slug: string | null; name: string }[];
}

export default function ClockDirectory() {
  const [searchParams] = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  const [locations, setLocations] = useState<TownSquare[] | null>(null);
  const [failed, setFailed] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadLocations() {
      try {
        const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/clock-directory`, { signal: controller.signal });
        if (!response.ok) throw new Error(`Clock directory request failed (${response.status})`);
        const data = await response.json() as { locations: TownSquare[] };
        if (!controller.signal.aborted) setLocations(data.locations);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }

    void loadLocations();
    return () => controller.abort();
  }, [attempt]);

  const locationParam = searchParams.get("location");
  const selected = locations?.find(({ locationId }) => String(locationId) === locationParam);
  useEffect(() => {
    if (selected) headingRef.current?.focus();
  }, [selected]);

  return (
    <main className="public-clock-directory">
      <div className="public-clock-directory-content">
        {locationParam !== null && <Link className="public-clock-back" to="/">← All town squares</Link>}
        <h1 ref={headingRef} className={selected ? undefined : "public-clock-directory-title"} tabIndex={-1}>
          {selected?.name ?? "Time v3 Clocks by Location"}
        </h1>
        {failed ? (
          <div role="status">
            <p>The public clock directory couldn’t load.</p>
            <button type="button" onClick={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}>Try again</button>
          </div>
        ) : !locations ? (
          <p role="status">Loading town squares…</p>
        ) : selected ? (
          selected.clocks.length ? (
            <ul className="public-clock-list" aria-label="Public clocks">
              {selected.clocks.map(({ groupId, slug, name }) => (
                <li key={groupId}>
                  <Link to={`/?${new URLSearchParams(slug ? { clock: slug } : { group_id: String(groupId) })}`}>
                    {name}<span aria-hidden="true">→</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p>No public clocks are listed for this town square.</p>
        ) : (
          <>
            {locationParam !== null && <p role="status">That town square couldn’t be found.</p>}
            {locations.length ? (
              <ul className="public-clock-list" aria-label="Town squares">
                {locations.map(({ locationId, name, clocks }) => (
                  <li key={locationId}>
                    <Link to={`/?location=${locationId}`}>
                      {name}<small>{clocks.length} {clocks.length === 1 ? "clock" : "clocks"}</small>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p role="status">No town squares are listed yet.</p>}
          </>
        )}
        {locations && (selected ? selected.clocks.length > 0 : locations.length > 0) && (
          <p className="public-clock-fullscreen-tip">
            <span>Mobile: open a clock and choose <strong>Add full-screen clock</strong> when offered.</span>
            <span>Desktop: <kbd>F11</kbd> for full screen (<kbd>⌃⌘F</kbd> on a Mac).</span>
          </p>
        )}
      </div>
    </main>
  );
}
