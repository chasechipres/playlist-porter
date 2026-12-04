import assert from "node:assert/strict";
import { test } from "node:test";

import { camelot, energyArc, flowOrder, keysCompatible, matchedTempo, tempoCompatible } from "../docs/js/flow.js";

// The standard Camelot wheel, by Spotify pitch class (0 = C … 11 = B).
const MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];

test("Camelot codes for every key and mode", () => {
  for (let k = 0; k < 12; k++) {
    assert.equal(camelot(k, 1), MAJOR[k], `major pitch class ${k}`);
    assert.equal(camelot(k, 0), MINOR[k], `minor pitch class ${k}`);
  }
});

test("Camelot is null for missing or out-of-range key and mode", () => {
  assert.equal(camelot(-1, 1), null); // Spotify's "no key detected"
  assert.equal(camelot(12, 1), null);
  assert.equal(camelot(null, 0), null);
  assert.equal(camelot(2.5, 0), null);
  assert.equal(camelot(0, null), null);
  assert.equal(camelot(0, 2), null);
});

test("compatible keys: same, ±1 with the same letter (wrapping), and the A/B pair", () => {
  for (const ok of [["8A", "8A"], ["8A", "9A"], ["8A", "7A"], ["8A", "8B"], ["12B", "1B"], ["1A", "12A"]]) {
    assert.ok(keysCompatible(...ok), ok.join("→"));
  }
  for (const bad of [["8A", "9B"], ["8A", "10A"], ["8A", "2A"], ["8B", "7A"], ["12A", "2A"]]) {
    assert.ok(!keysCompatible(...bad), bad.join("→"));
  }
});

test("tempo within 6%, counting half and double time", () => {
  assert.ok(tempoCompatible(120, 127)); // 5.8%
  assert.ok(!tempoCompatible(120, 128)); // 6.7%
  assert.ok(tempoCompatible(140, 70)); // half time
  assert.ok(tempoCompatible(70, 143)); // double time, 2% off
  assert.ok(!tempoCompatible(100, 160));
  assert.equal(matchedTempo(140, 71), 142);
  assert.equal(matchedTempo(70, 140), 70);
});

let n = 0;
const row = (name, tempo, key, mode, energy = null) => ({ row: ++n + 1, name, tempo, key, mode, energy });
const names = (rows) => rows.map((r) => r.name);

test("starts from the chosen track and only takes compatible steps", () => {
  const rows = [
    row("far", 160, 0, 1), // 8B, too fast for anything
    row("start", 120, 9, 0), // 8A
    row("relative", 122, 0, 1), // 8B: pair of 8A
    row("up", 124, 4, 0), // 9A
    row("clash", 121, 1, 1), // 3B: no compatible neighbour
  ];
  const { rows: out, ordered, missing } = flowOrder(rows, rows[1].row);
  assert.equal(ordered, 5);
  assert.equal(missing, 0);
  assert.deepEqual(names(out).slice(0, 3), ["start", "relative", "up"]);
  assert.deepEqual(names(out).sort(), names(rows).sort()); // nothing dropped
});

test("each step is compatible when a compatible track exists", () => {
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push(row(`t${i}`, 100 + ((i * 7) % 30), (i * 5) % 12, i % 2));
  const { rows: out } = flowOrder(rows, rows[0].row);
  assert.equal(out.length, rows.length);
  const codes = out.map((r) => camelot(r.key, r.mode));
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    const options = out.slice(i).filter(
      (r) => keysCompatible(codes[i - 1], camelot(r.key, r.mode)) && tempoCompatible(prev.tempo, r.tempo)
    );
    if (options.length) {
      assert.ok(keysCompatible(codes[i - 1], codes[i]), `step ${i} key`);
      assert.ok(tempoCompatible(prev.tempo, out[i].tempo), `step ${i} tempo`);
    }
  }
});

const tempos = (list, start) => {
  const rows = list.map((t) => row(`${t}`, t, 9, 0)); // all 8A
  return flowOrder(rows, rows[list.indexOf(start)].row).rows.map((r) => r.tempo);
};

test("energy arc rises over the first 70%, then eases back to the start level", () => {
  assert.deepEqual(
    energyArc(10, 0.1, 1).map((e) => +e.toFixed(2)),
    [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1, 0.7, 0.4, 0.1]
  );
  assert.deepEqual(energyArc(1, 0.5, 0.9), [0.5]);
});

test("energy shapes the set: rises to the peak at 70%, then falls", () => {
  // Ten tracks in one key, all within 2 BPM, so only Energy decides the order.
  const energies = [0.12, 0.47, 0.93, 0.31, 0.66, 0.99, 0.22, 0.58, 0.81, 0.39];
  const rows = energies.map((e, i) => row(`e${e}`, 120 + (i % 3), 9, 0, e));
  const out = flowOrder(rows, rows[0].row).rows.map((r) => r.energy);
  assert.deepEqual(out.slice(0, 7), [0.12, 0.31, 0.39, 0.58, 0.66, 0.81, 0.99]); // build
  assert.ok(out[7] < out[6] && out[8] < out[7], "eases off after the peak");
});

test("energy beats tempo for the shape: a slower high-energy track can follow", () => {
  // The ballad is faster, which the tempo build would prefer; the rage track
  // is slower but higher energy, so it is the next step up.
  const rows = [row("start", 120, 9, 0, 0.5), row("ballad", 124, 9, 0, 0.2), row("rage", 117, 9, 0, 0.9)];
  assert.deepEqual(names(flowOrder(rows, rows[0].row).rows), ["start", "rage", "ballad"]);
  const noEnergy = rows.map((r) => ({ ...r, energy: null }));
  assert.deepEqual(names(flowOrder(noEnergy, rows[0].row).rows), ["start", "ballad", "rage"]);
});

test("energy never overrides key or tempo compatibility", () => {
  const rows = [
    row("start", 120, 9, 0, 0.5), // 8A
    row("loud clash", 121, 1, 1, 1), // 3B: perfect energy, wrong key
    row("loud too fast", 140, 9, 0, 1), // right key, 17% faster
    row("quiet fit", 122, 9, 0, 0.3),
  ];
  assert.equal(names(flowOrder(rows, rows[0].row).rows)[1], "quiet fit");
});

test("without Energy, builds by tempo: prefers the slightly faster of two equal choices", () => {
  assert.deepEqual(tempos([108, 110, 112], 110), [110, 112, 108]);
});

test("without Energy, cools down over the last 30%: prefers the slightly slower choice", () => {
  // Seven tracks: the first five build (ceil(7 × 0.7)), then from 104 the set
  // turns down. 105 is nearer to 104 than 102.9, but the cool-down picks 102.9.
  assert.deepEqual(tempos([100, 101, 102, 103, 104, 102.9, 105], 100), [100, 101, 102, 103, 104, 102.9, 105]);
});

test("rows missing tempo or key go at the end in CSV order", () => {
  const rows = [
    row("no tempo", null, 9, 0),
    row("a", 120, 9, 0),
    row("no key", 120, -1, 1),
    row("b", 121, 9, 0),
    row("no mode", 120, 9, null),
    row("zero tempo", 0, 9, 0),
  ];
  const { rows: out, ordered, missing } = flowOrder(rows, rows[3].row);
  assert.deepEqual(names(out), ["b", "a", "no tempo", "no key", "no mode", "zero tempo"]);
  assert.deepEqual([ordered, missing], [2, 4]);
});

test("unknown start row falls back to the first usable track", () => {
  const rows = [row("x", null, null, null), row("a", 120, 9, 0), row("b", 121, 9, 0)];
  assert.deepEqual(names(flowOrder(rows, 999).rows), ["a", "b", "x"]);
  assert.deepEqual(names(flowOrder(rows, null).rows), ["a", "b", "x"]);
});

test("no usable rows keeps CSV order", () => {
  const rows = [row("x", null, null, null), row("y", 120, -1, 0)];
  const result = flowOrder(rows, null);
  assert.deepEqual(names(result.rows), ["x", "y"]);
  assert.equal(result.ordered, 0);
});
