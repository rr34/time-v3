import { memo } from "react";
import type { BodiesDict, BodyData } from "../types/interfaces";
import { industrialTimeZone } from "../utils/functions";
import { bodyStyleMap, getStarFill, hourMarkSolarSystemBodies, hourMarkStars } from "./clockScreenUtils";

interface ClockHourMarksProps {
  moments: string[];
  bodies: BodiesDict;
  width: number;
  height: number;
  magRankAllMax: number;
  selection: string;
}

const allBodyKeys = [...hourMarkSolarSystemBodies, ...hourMarkStars].map(({ key }) => key);

const hourMs = 60 * 60 * 1000;
const hourLabel = new Intl.DateTimeFormat("en-GB", {
  timeZone: industrialTimeZone,
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

interface BodyHourMarksProps {
  times: number[];
  body: BodyData;
  width: number;
  height: number;
  fill: string;
}

function BodyHourMarks({ times, body, width, height, fill }: BodyHourMarksProps) {
  const xs = body["pixelpos x"];
  const ys = body["pixelpos y"];
  const last = times.length - 1;
  if (xs?.length !== times.length || ys?.length !== times.length) return null;

  const scale = Math.min(width, height);
  const tickHalfLength = scale * 0.017;
  const fontSize = scale * 0.036;
  const labelDistance = tickHalfLength + fontSize;
  const marks = [];
  let index = 0;

  // Eastern offsets are whole hours. Format each boundary in Eastern time so
  // the displayed hour follows daylight saving transitions.
  for (let hour = Math.ceil(times[0] / hourMs) * hourMs; hour <= times[last]; hour += hourMs) {
    // The gallery timestamps are ordered. A tie stays on the earlier sample.
    while (index < last && Math.abs(times[index + 1] - hour) < Math.abs(times[index] - hour)) {
      index += 1;
    }

    const x = xs[index];
    const y = ys[index];
    if (!(x >= 0 && x <= width && y >= 0 && y <= height)) continue;

    const before = Math.max(0, index - 1);
    const after = Math.min(last, index + 1);
    const dx = xs[after] - xs[before];
    const dy = ys[after] - ys[before];
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length === 0) continue;

    const side = dx > 0 ? -1 : 1;
    const normalX = side * -dy / length;
    const normalY = side * dx / length;
    const labelX = Math.min(width - 2 * fontSize, Math.max(2 * fontSize, x + normalX * labelDistance));
    const labelY = Math.min(height - fontSize, Math.max(fontSize, y + normalY * labelDistance));

    marks.push(
      <g key={hour}>
        <line x1={x - normalX * tickHalfLength} y1={y - normalY * tickHalfLength}
          x2={x + normalX * tickHalfLength} y2={y + normalY * tickHalfLength}
          stroke="currentColor" strokeWidth={scale * 0.004} strokeLinecap="round" />
        <text x={labelX} y={labelY} textAnchor="middle" dominantBaseline="middle"
          stroke="black" strokeWidth={scale * 0.005} strokeLinejoin="round" paintOrder="stroke">
          {hourLabel.format(hour)}
        </text>
      </g>
    );
  }

  if (!marks.length) return null;

  return (
    <g aria-label={body.ReadableName?.trim()} pointerEvents="none" color={fill} fill="currentColor" fontSize={fontSize}>
      {marks}
    </g>
  );
}

const ClockHourMarks = memo(function ClockHourMarks({ moments, bodies, width, height, magRankAllMax, selection }: ClockHourMarksProps) {
  const times = moments.map(Date.parse);
  if (times.length < 2 || !times.every(Number.isFinite)) return null;
  const keys = selection === "all" ? allBodyKeys : [selection];

  return (
    <g aria-label="Celestial hour marks">
      {keys.map((key) => {
        const body = bodies[key];
        if (!body) return null;
        const type = body.type?.toLowerCase();
        const baseFill = bodyStyleMap[key]?.fill ?? bodyStyleMap[type]?.fill ?? "white";
        const fill = type === "star" ? getStarFill(baseFill, body.MagRankAll, magRankAllMax) : baseFill;
        return <BodyHourMarks key={key} times={times} body={body} width={width} height={height} fill={fill} />;
      })}
    </g>
  );
});

export default ClockHourMarks;
