import { isValidElement, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { clockStringsTimestamp, formatIndustrialDate, msToTime, useIntervalTimestamp } from "../utils/functions";
import type { DailyEventsObj } from "../types/interfaces";
import "./ClockStrings.css";

function formatDistance(distanceAu: number | undefined) {
  if (typeof distanceAu !== "number" || !Number.isFinite(distanceAu)) return undefined;
  return `${distanceAu.toFixed(6)} AU`;
}


function getSunTwilightString(artifaes: number[], currentIndex: number, windowSize: number = 50): string {
  const totalFrames = artifaes.length;
  const currentArt = artifaes[currentIndex];

  // Determine direction (rising or setting) using a small window
  const start = Math.max(0, currentIndex - windowSize);
  const end = Math.min(totalFrames - 1, currentIndex + windowSize);
  const windowArtifaes = artifaes.slice(start, end + 1);

  const first = windowArtifaes[0];
  const last = windowArtifaes[windowArtifaes.length - 1];

  if (currentArt < -18) return "Nighttime";
  if (currentArt < -12) return "Astronomical Twilight";
  if (currentArt < -6)  return "Nautical Twilight";
  if (currentArt < -0.833)   return "Civil Twilight";
  // 0.5332 is the diameter of the sun, so half of it should be when the sun breaks the horizon ignoring atmospheric light bending effect
  if (currentArt < 0.5332/2) {
    return last > first ? "Sunrise" : "Sunset";
  }
  return "Daytime";
}

interface ClockValueProps {
  value: number | string | null | undefined;
  degrees?: boolean;
}

function ClockDigits({ text }: { text: string }) {
  const runRef = useRef<HTMLSpanElement>(null);
  const previousText = useRef(text);

  useLayoutEffect(() => {
    const previous = previousText.current;
    previousText.current = text;
    if (previous === text || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    runRef.current?.querySelectorAll<HTMLSpanElement>("[data-digit-index]").forEach((digit) => {
      const index = Number(digit.dataset.digitIndex);
      if (previous[index] === text[index]) return;

      digit.getAnimations().forEach((animation) => animation.cancel());
      digit.animate(
        [
          { transform: "perspective(2em) rotateX(-75deg)", color: "var(--readout-highlight)" },
          { transform: "perspective(2em) rotateX(0deg)", color: "var(--readout-color)" },
        ],
        { duration: 180, easing: "ease-out" },
      );
    });
  }, [text]);

  return (
    <span ref={runRef}>
      {text.split("").map((character, index) => (
        /\d/.test(character)
          ? <span key={index} className="clock-strings-digit" data-digit-index={index}>{character}</span>
          : character
      ))}
    </span>
  );
}

function ClockValue({ value, degrees }: ClockValueProps) {
  if (value == null) return <span className="clock-strings-value">—</span>;

  const text = String(value).replace(/^-/, "−");
  const [reading, dayUnit, time] = text.split(/ (days?), /);

  return (
    <span className="clock-strings-value">
      <span className="clock-strings-accessible-value">{text}{degrees && "°"}</span>
      <span aria-hidden="true">
        <ClockDigits text={reading} />
        {degrees && "°"}
        {dayUnit && <> <span className="clock-strings-unit">{dayUnit},</span> <ClockDigits text={time} /></>}
      </span>
    </span>
  );
}


interface ClockStringsProps {
  deo: DailyEventsObj;
  addHours: number;
  locationName?: string | null;
}

function clockReadout(deo: DailyEventsObj, nowSecond: number, locationName?: string | null) {
  const available = deo.sundaily.length > 0 && deo.sundaily[0] !== 0;
  const next = (dates: number[]) => available ? dates.findIndex((date) => nowSecond < date) : 0;
  const sunIndex = next(deo.sundaily);
  const moonIndex = next(deo.moondaily);
  const detailIndex = next(deo.momentsarrayDetails);
  const sun = deo.sunmoonDetails?.sun;
  const moon = deo.sunmoonDetails?.moon;
  const sunArtifaes = sun?.artifaes;
  const twilight = typeof sunArtifaes?.[detailIndex] === "number"
    ? getSunTwilightString(sunArtifaes, detailIndex)
    : null;
  const dateLabel = formatIndustrialDate(nowSecond, false);
  const contextLine = [locationName, dateLabel, twilight ?? "Loading…"].filter(Boolean).join(" · ");

  let sunEvents: ReactNode = null;
  let dayNightLength: ReactNode = null;
  let moonEvents: ReactNode = null;
  let moonPhase: ReactNode = null;

  // sun events string
  if (sunIndex === 4 || sunIndex === 8) {
    const since_ms = nowSecond - deo.sundaily[sunIndex - 1];
    const until_ms = deo.sundaily[sunIndex] - nowSecond;
    sunEvents = <>
      <ClockValue value={msToTime(since_ms)} /> since midnight at artifae <ClockValue value={deo.sundailydata?.artifaes?.[sunIndex-1]} degrees />.{" "}
      <ClockValue value={msToTime(until_ms)} /> until sunrise at azimuth <ClockValue value={deo.sundailydata?.azimuths?.[sunIndex]} degrees />.
    </>;
  } else if (sunIndex === 5 || sunIndex === 9) {
    const since_ms = nowSecond - deo.sundaily[sunIndex - 1];
    const until_ms = deo.sundaily[sunIndex] - nowSecond;
    sunEvents = <>
      <ClockValue value={msToTime(since_ms)} /> since sunrise at azimuth <ClockValue value={deo.sundailydata?.azimuths?.[sunIndex-1]} degrees />.{" "}
      <ClockValue value={msToTime(until_ms)} /> until high noon at artifae <ClockValue value={deo.sundailydata?.artifaes?.[sunIndex]} degrees />.
    </>;
  } else if (sunIndex === 6) {
    const since_ms = nowSecond - deo.sundaily[sunIndex - 1];
    const until_ms = deo.sundaily[sunIndex] - nowSecond;
    sunEvents = <>
      <ClockValue value={msToTime(since_ms)} /> since high noon at artifae <ClockValue value={deo.sundailydata?.artifaes?.[sunIndex-1]} degrees />.{" "}
      <ClockValue value={msToTime(until_ms)} /> until sunset at azimuth <ClockValue value={deo.sundailydata?.azimuths?.[sunIndex]} degrees />.
    </>;
  } else if (sunIndex === 7) {
    const since_ms = nowSecond - deo.sundaily[sunIndex - 1];
    const until_ms = deo.sundaily[sunIndex] - nowSecond;
    sunEvents = <>
      <ClockValue value={msToTime(since_ms)} /> since sunset at azimuth <ClockValue value={deo.sundailydata?.azimuths?.[sunIndex-1]} degrees />.{" "}
      <ClockValue value={msToTime(until_ms)} /> until midnight at artifae <ClockValue value={deo.sundailydata?.artifaes?.[sunIndex]} degrees />.
    </>;
  }

  // moon events string
  if (moonIndex === 2 || moonIndex === 4) {
    const since_ms = nowSecond - deo.moondaily[moonIndex - 1];
    const until_ms = deo.moondaily[moonIndex] - nowSecond;
    moonEvents = <>
      <ClockValue value={msToTime(since_ms)} /> since moonset at azimuth <ClockValue value={deo.moondailydata?.azimuths?.[moonIndex-1]} degrees />.{" "}
      <ClockValue value={msToTime(until_ms)} /> until moonrise at azimuth <ClockValue value={deo.moondailydata?.azimuths?.[moonIndex]} degrees />.
    </>;
  } else if (moonIndex === 3 || moonIndex === 5) {
    const since_ms = nowSecond - deo.moondaily[moonIndex - 1];
    const until_ms = deo.moondaily[moonIndex] - nowSecond;
    moonEvents = <>
      <ClockValue value={msToTime(since_ms)} /> since moonrise at azimuth <ClockValue value={deo.moondailydata?.azimuths?.[moonIndex-1]} degrees />.{" "}
      <ClockValue value={msToTime(until_ms)} /> until moonset at azimuth <ClockValue value={deo.moondailydata?.azimuths?.[moonIndex]} degrees />.
    </>;
  }

  // moon phase string todo: correct the calculation of the moon phase name to be from phase angle instead of time-based.
  const timedelta_new = nowSecond - deo.nearestnew;
  const timedelta_full = nowSecond - deo.nearestfull;
  if (Math.abs(timedelta_new) < Math.abs(timedelta_full) && Math.sign(timedelta_new) > 0) {
    const timedelta_str: string = msToTime(Math.abs(timedelta_new));
    const eclipse_string: string = (deo.nearestnewangle > 178.5) ? ' > ~~178.5° means solar eclipse.' : '';
    moonPhase = <>
      Waxing crescent. <ClockValue value={timedelta_str} /> since new moon at <ClockValue value={deo.nearestnewangle} degrees /> phase angle.{eclipse_string}
    </>;
  } else if (Math.abs(timedelta_new) < Math.abs(timedelta_full) && Math.sign(timedelta_new) < 0) {
    const timedelta_str: string = msToTime(Math.abs(timedelta_new));
    const eclipse_string: string = (deo.nearestnewangle > 178.5) ? ' > than ~~178.5° means solar eclipse.' : '';
    moonPhase = <>
      Waning crescent. <ClockValue value={timedelta_str} /> until new moon at <ClockValue value={deo.nearestnewangle} degrees /> phase angle.{eclipse_string}
    </>;
  } else if (Math.abs(timedelta_new) > Math.abs(timedelta_full) && Math.sign(timedelta_full) > 0) {
    const timedelta_str: string = msToTime(Math.abs(timedelta_full));
    const eclipse_string: string = (deo.nearestfullangle < 1.5) ? ' < ~1.5° means lunar eclipse.' : '';
    moonPhase = <>
      Waning gibbous. <ClockValue value={timedelta_str} /> since full moon at <ClockValue value={deo.nearestfullangle} degrees /> phase angle.{eclipse_string}
    </>;
  } else if (Math.abs(timedelta_new) > Math.abs(timedelta_full) && Math.sign(timedelta_full) < 0) {
    const timedelta_str: string = msToTime(Math.abs(timedelta_full));
    const eclipse_string: string = (deo.nearestfullangle < 1.5) ? ' < ~1.5° means lunar eclipse.' : '';
    moonPhase = <>
      Waxing gibbous. <ClockValue value={timedelta_str} /> until full moon at <ClockValue value={deo.nearestfullangle} degrees /> phase angle.{eclipse_string}
    </>;
  }

  // day and night length string. todo: only update when sunIndex changes
  if (sunIndex === 4 || sunIndex === 5) {
    const day_ms = deo.sundaily[6] - deo.sundaily[4];
    const night_ms = deo.sundaily[4] - deo.sundaily[2];
    const daylengthchange_ms = day_ms - (deo.sundaily[2] - deo.sundaily[0]);
    dayNightLength = <>
      <ClockValue value={msToTime(day_ms, false)} /> day length / <ClockValue value={msToTime(night_ms, false)} /> night length. Change: <ClockValue value={msToTime(daylengthchange_ms, true, true)} />
    </>;
  } else if (sunIndex === 6 || sunIndex === 7) {
      const day_ms = deo.sundaily[6] - deo.sundaily[4];
      const night_ms = deo.sundaily[8] - deo.sundaily[6];
      const daylengthchange_ms = day_ms - (deo.sundaily[2] - deo.sundaily[0]);
      dayNightLength = <>
      <ClockValue value={msToTime(day_ms, false)} /> day length / <ClockValue value={msToTime(night_ms, false)} /> night length. Change: <ClockValue value={msToTime(daylengthchange_ms, true, true)} />
    </>;
  } else if (sunIndex === 8 || sunIndex === 9) {
      const day_ms = deo.sundaily[10] - deo.sundaily[8];
      const night_ms = deo.sundaily[8] - deo.sundaily[6];
    const daylengthchange_ms = day_ms - (deo.sundaily[6] - deo.sundaily[4]);
    dayNightLength = <>
      <ClockValue value={msToTime(day_ms, false)} /> day length / <ClockValue value={msToTime(night_ms, false)} /> night length. Change: <ClockValue value={msToTime(daylengthchange_ms, true, true)} />
    </>;
  }

  return { sun, moon, sunArtifaes, detailIndex, contextLine, sunEvents, dayNightLength, moonEvents, moonPhase };
}

function readoutText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(readoutText).join("");
  if (!isValidElement<ClockValueProps & { children?: ReactNode }>(node)) return "";
  if (node.type === ClockValue) {
    const { value, degrees } = node.props;
    return value == null ? "—" : String(value).replace(/^-/, "−") + (degrees ? "°" : "");
  }
  return readoutText(node.props.children);
}

export function captureClockStrings(deo: DailyEventsObj, moment: number, location: string) {
  const { sun, moon, sunArtifaes, detailIndex, contextLine, sunEvents, dayNightLength, moonEvents, moonPhase } = clockReadout(deo, moment, location);
  return [
    "Sun", contextLine,
    readoutText(<>Azimuth <ClockValue value={sun?.azimuths?.[detailIndex]} degrees /> · Artifae <ClockValue value={sunArtifaes?.[detailIndex]} degrees /> · Distance <ClockValue value={formatDistance(sun?.distances?.[detailIndex])} /></>),
    readoutText(sunEvents), readoutText(dayNightLength),
    "Moon",
    readoutText(<>Azimuth <ClockValue value={moon?.azimuths?.[detailIndex]} degrees /> · Artifae <ClockValue value={moon?.artifaes?.[detailIndex]} degrees /> · Distance <ClockValue value={formatDistance(moon?.distances?.[detailIndex])} /></>),
    readoutText(moonEvents),
    readoutText(<>Moon phase angle: <ClockValue value={moon?.moonphaseangles?.[detailIndex]} degrees /></>),
    readoutText(moonPhase),
  ].filter(Boolean).join("\n");
}

const ClockStrings = ({ deo, addHours, locationName }: ClockStringsProps) => {
  const [searchParams] = useSearchParams();
  const debug = searchParams.get("debug") === "1";
  const nowSecond = clockStringsTimestamp(useIntervalTimestamp(1000), addHours);
  const { sun, moon, sunArtifaes, detailIndex, contextLine, sunEvents, dayNightLength, moonEvents, moonPhase } = clockReadout(deo, nowSecond, locationName);
  return (
    <div className="clock-strings">
      <div className="clock-strings-content">
        <section className="clock-strings-section clock-strings-section--sun" aria-labelledby="clock-strings-sun">
          <h2 id="clock-strings-sun">Sun</h2>
          <div className="clock-strings-readout">
            <p className="clock-strings-twilight">{contextLine}</p>
            <p className="clock-strings-coordinates">
              <span>Azimuth <ClockValue value={sun?.azimuths?.[detailIndex]} degrees /></span>
              <span>Artifae <ClockValue value={sunArtifaes?.[detailIndex]} degrees /></span>
              <span>Distance <ClockValue value={formatDistance(sun?.distances?.[detailIndex])} /></span>
            </p>
            {sunEvents && <p>{sunEvents}</p>}
            {dayNightLength && <p>{dayNightLength}</p>}
          </div>
        </section>
        <section className="clock-strings-section clock-strings-section--moon" aria-labelledby="clock-strings-moon">
          <h2 id="clock-strings-moon">Moon</h2>
          <div className="clock-strings-readout">
            <p className="clock-strings-coordinates">
              <span>Azimuth <ClockValue value={moon?.azimuths?.[detailIndex]} degrees /></span>
              <span>Artifae <ClockValue value={moon?.artifaes?.[detailIndex]} degrees /></span>
              <span>Distance <ClockValue value={formatDistance(moon?.distances?.[detailIndex])} /></span>
            </p>
            {moonEvents && <p>{moonEvents}</p>}
            <p>Moon phase angle: <ClockValue value={moon?.moonphaseangles?.[detailIndex]} degrees /></p>
            {moonPhase && <p>{moonPhase}</p>}
          </div>
        </section>
        {debug && (
          <div className="clock-strings-footer">
            <div>Industrial Time: {formatIndustrialDate(nowSecond, true)}</div>
            Computer Time: {new Date(nowSecond).toISOString()}
          </div>
        )}
      </div>
    </div>
  );
};

export default ClockStrings;
