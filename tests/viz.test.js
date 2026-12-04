import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { readRows } from "../docs/js/csv.js";
import { camelot, flowOrder, keysCompatible } from "../docs/js/flow.js";
import { energyPoints, keyHue, pickImage, placeholderCover, smoothPath } from "../docs/js/viz.js";

test("key colours: a hue per wheel number, neighbours 30° apart, A and B share it", () => {
  const hues = Array.from({ length: 12 }, (_, i) => keyHue(`${i + 1}A`).hue);
  assert.equal(new Set(hues).size, 12);
  for (let i = 0; i < 12; i++) {
    const d = Math.abs(hues[i] - hues[(i + 1) % 12]);
    assert.equal(Math.min(d, 360 - d), 30); // 12 wraps round to 1
  }
  assert.deepEqual(keyHue("8A"), { hue: keyHue("8B").hue, minor: true });
  assert.equal(keyHue("8B").minor, false);
});

test("no colour without a valid Camelot code", () => {
  for (const code of [null, undefined, "", "0A", "13B", "x"]) assert.equal(keyHue(code), null);
});

test("energy points: spread across the width, high energy at the top, gaps skipped", () => {
  const pts = energyPoints([0, 1, null, 0.5], { width: 100, height: 50, pad: 5 });
  assert.deepEqual(pts, [
    { i: 0, x: 5, y: 45 },
    { i: 1, x: 35, y: 5 },
    { i: 3, x: 95, y: 25 },
  ]);
});

test("energy points can fit a narrower range, clamping outside it", () => {
  const pts = energyPoints([0.4, 0.8, 0.9], { width: 100, height: 50, pad: 0, min: 0.4, max: 0.8 });
  assert.deepEqual(pts.map((p) => p.y), [50, 0, 0]);
});

test("a single track sits in the middle", () => {
  assert.deepEqual(energyPoints([0.5], { width: 100, height: 50, pad: 5 }), [{ i: 0, x: 50, y: 25 }]);
});

test("smooth path passes through every point", () => {
  assert.equal(smoothPath([]), "");
  assert.equal(smoothPath([{ x: 1, y: 2 }]), "M1 2");
  const pts = [{ x: 0, y: 10 }, { x: 10, y: 0 }, { x: 20, y: 10 }];
  const d = smoothPath(pts);
  assert.match(d, /^M0 10 C/);
  assert.equal((d.match(/C/g) ?? []).length, 2);
  assert.ok(d.includes(" 10 0 C") && d.endsWith(" 20 10"));
});

test("the bundled example has every audio feature and flows as one arc", () => {
  const rows = readRows(readFileSync(new URL("../docs/sample/Sunset_Drive.csv", import.meta.url), "utf8"), "Sunset_Drive.csv");
  assert.ok(rows.length >= 12);
  assert.ok(rows.every((r) => r.name && r.artists && camelot(r.key, r.mode) && r.tempo > 0 && r.energy >= 0 && r.energy <= 1));
  const { rows: ordered, ordered: n, missing } = flowOrder(rows, null);
  assert.deepEqual([n, missing], [rows.length, 0]);
  // Every step is a compatible key, and the peak comes after the start and before the end.
  for (let i = 1; i < ordered.length; i++) {
    assert.ok(keysCompatible(camelot(ordered[i - 1].key, ordered[i - 1].mode), camelot(ordered[i].key, ordered[i].mode)), `step ${i}`);
  }
  const energies = ordered.map((r) => r.energy);
  const peak = energies.indexOf(Math.max(...energies));
  assert.ok(peak > ordered.length / 2 && peak < ordered.length - 1);
  assert.ok(energies[0] < energies[peak] && energies.at(-1) < energies[peak]);
});

test("cover thumbnail: the smallest image at least 64px wide", () => {
  const images = [
    { url: "big", width: 640, height: 640 },
    { url: "mid", width: 300, height: 300 },
    { url: "tiny", width: 60, height: 60 },
  ];
  assert.equal(pickImage(images), "mid");
  assert.equal(pickImage(images, 400), "big");
});

test("cover thumbnail: mosaics without a width count, tiny-only falls back, none is null", () => {
  assert.equal(pickImage([{ url: "mosaic", width: null, height: null }]), "mosaic");
  assert.equal(pickImage([{ url: "a", width: 40 }, { url: "b", width: 50 }]), "b");
  assert.equal(pickImage([]), null);
  assert.equal(pickImage(null), null);
  assert.equal(pickImage([{ width: 300 }]), null);
});

test("generated covers are stable per name, differ between names, and use the first letter", () => {
  assert.deepEqual(placeholderCover("Road Trip"), placeholderCover("Road Trip"));
  assert.notDeepEqual(placeholderCover("Road Trip").hues, placeholderCover("Night Drive").hues);
  const { hues, initial } = placeholderCover("  ëlan vital");
  assert.equal(initial, "Ë");
  assert.ok(hues.every((h) => Number.isInteger(h) && h >= 0 && h < 360));
  assert.equal(hues[1], (hues[0] + 50) % 360);
  assert.equal(placeholderCover("2am").initial, "2");
  assert.equal(placeholderCover("!!!").initial, "♪");
});
