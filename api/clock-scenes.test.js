import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClockScene } from "./clock-scenes.js";

const iso = (ms) => new Date(ms).toISOString();
const reference = Date.parse("2026-12-31T12:00:00.000Z");
const minute = 60_000;
const oneHourMoments = Array.from({ length: 21 }, (_, i) => iso(reference + (i * 3 - 30) * minute));
const sixHourMoments = Array.from({ length: 31 }, (_, i) => iso(reference + (i * 12 - 60) * minute));
const industrialMomentUtc = iso(reference + 1375);

function capture(moments, durationSeconds) {
  return {
    requestId: "f183bc2c-e60e-4faf-8f01-2cd2b8cd9a89",
    clock: "dublin",
    photoId: 4,
    imageUrl: "https://media.example.com/photo.png",
    width: 3000,
    height: 2000,
    imageOpacity: 0.7,
    moments,
    durationSeconds,
    location: "Dublin, Ohio",
    sunTimes: [-12, -9, -6, -3, 1].map((hours) => iso(reference + hours * 60 * minute)),
    skyElements: [{
      tag: "rect", attributes: [["fill", "#00051b"]], text: "", children: [{
        tag: "animate", attributes: [["attributeName", "fill"], ["dur", `${durationSeconds}s`]],
        text: "", children: [],
      }],
    }],
  };
}

test("exports the selected sweep and the separate clock strings timestamp", () => {
  for (const [moments, durationSeconds] of [[oneHourMoments, 21], [sixHourMoments, 31 * (2 / 3)]]) {
    const saved = parseClockScene({ ...capture(moments, durationSeconds), industrialMomentUtc });
    assert.equal(saved.schemaVersion, 2);
    assert.equal(saved.industrialMomentUtc, industrialMomentUtc);
    assert.notEqual(saved.industrialMomentUtc, moments[Math.floor(moments.length / 2)]);
    assert.deepEqual(saved.sky.moments, moments);
    assert.equal(saved.sky.durationSeconds, durationSeconds);
  }
});

test("uses Sun events around the industrial moment independently of the sky window", () => {
  const source = capture(sixHourMoments, 31 * (2 / 3));
  const beforeSweep = iso(reference - 90 * minute);
  assert.equal(parseClockScene({ ...source, industrialMomentUtc: beforeSweep }).industrialMomentUtc, beforeSweep);
  assert.throws(() => parseClockScene({ ...source, industrialMomentUtc: source.sunTimes.at(-1) }), /Sun events/);
  const reversed = [...source.moments].reverse();
  assert.throws(() => parseClockScene({ ...source, moments: reversed, industrialMomentUtc }), /sky sweep/);
});

test("keeps version 1 captures from older clock pages readable", () => {
  const legacy = parseClockScene(capture(oneHourMoments, 21));
  assert.equal(legacy.schemaVersion, 1);
  assert.equal(legacy.industrialMomentUtc, oneHourMoments[10]);
  assert.throws(() => parseClockScene(capture(sixHourMoments, 31 * (2 / 3))), /industrial moment/);
});
