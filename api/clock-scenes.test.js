import assert from "node:assert/strict";
import { test } from "node:test";
import { createClockSceneExportRouter, parseClockScene } from "./clock-scenes.js";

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

test("preserves the static celestial hour-mark layer in the animated sky SVG", () => {
  const source = capture(sixHourMoments, 31 * (2 / 3));
  const node = (tag, attributes, children = [], text = "") => ({ tag, attributes: Object.entries(attributes), children, text });
  const tick = node("line", { x1: "80", y1: "110", x2: "96", y2: "150",
    stroke: "currentColor", "stroke-width": "8", "stroke-linecap": "round" });
  const label = node("text", { x: "100", y: "160", "text-anchor": "middle", "dominant-baseline": "middle",
    stroke: "black", "stroke-width": "10", "stroke-linejoin": "round", "paint-order": "stroke" }, [], "08:00");
  source.skyElements.push(node("g", { "aria-label": "Celestial hour marks" }, [
    node("g", { "aria-label": "Sun", "pointer-events": "none", color: "#ffd099", fill: "currentColor", "font-size": "72" }, [
      node("g", {}, [tick, label]),
    ]),
  ]));

  const saved = parseClockScene({ ...source, industrialMomentUtc });
  assert.match(saved.sky.svg, /<animate .*<g aria-label="Celestial hour marks">/);
  assert.match(saved.sky.svg, /<g aria-label="Sun" pointer-events="none" color="#ffd099" fill="currentColor" font-size="72">/);
  assert.match(saved.sky.svg, /<line x1="80" y1="110" x2="96" y2="150" stroke="currentColor" stroke-width="8" stroke-linecap="round"><\/line>/);
  assert.match(saved.sky.svg, /<text x="100" y="160" .*?>08:00<\/text>/);

  tick.attributes.push(["onclick", "alert(1)"]);
  assert.throws(() => parseClockScene({ ...source, industrialMomentUtc }), /Invalid sky attribute/);
});

test("keeps version 1 captures from older clock pages readable", () => {
  const legacy = parseClockScene(capture(oneHourMoments, 21));
  assert.equal(legacy.schemaVersion, 1);
  assert.equal(legacy.industrialMomentUtc, oneHourMoments[10]);
  assert.throws(() => parseClockScene(capture(sixHourMoments, 31 * (2 / 3))), /industrial moment/);
});

function scenePostStatus(token, bearer) {
  const router = createClockSceneExportRouter({ token });
  return new Promise((resolve, reject) => {
    const req = {
      method: "POST", url: "/", headers: {}, body: {},
      get: () => `Bearer ${bearer}`,
    };
    const res = {
      set() { return this; },
      status(code) { this.code = code; return this; },
      json() { resolve(this.code); },
    };
    router.handle(req, res, (error) => reject(error ?? new Error("Scene route did not respond.")));
  });
}

test("accepts a typed passphrase with spaces, punctuation, and Unicode", async () => {
  const passphrase = "Lanterns at dusk #café!";
  const encode = (value) => `passphrase.${Buffer.from(value).toString("base64url")}`;
  // An empty scene returns 400 only after passing authentication.
  assert.equal(await scenePostStatus(passphrase, encode(passphrase)), 400);
  assert.equal(await scenePostStatus(passphrase, encode(`${passphrase} `)), 401);
  assert.equal(await scenePostStatus("", encode(passphrase)), 503);
});

test("continues to accept legacy bearer tokens", async () => {
  const token = "A".repeat(48);
  assert.equal(await scenePostStatus(token, token), 400);
});
