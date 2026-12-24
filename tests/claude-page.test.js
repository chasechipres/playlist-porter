import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { ONE_REQUEST_TRACKS, requestCount, rework } from "../claude-page/ask.js";
import { AiError, allPlaylists, buildLibrary } from "../docs/js/ai.js";
import { csv, uri } from "./helpers.js";

const library = (count, lists = 1) =>
  buildLibrary(
    Array.from({ length: lists }, (_, l) => ({
      name: `List ${l + 1}`,
      text: csv(
        Array.from({ length: count / lists }, (_, i) => [uri(l * 100000 + i), `Song ${i}`, `Artist ${i % 90}`, 100 + (i % 50), (i % 100) / 100]),
        ["Track URI", "Track Name", "Artist Name(s)", "Tempo", "Energy"]
      ),
    }))
  );
const tableNumbers = (prompt) => [...prompt.matchAll(/^(\d+)\|/gm)].map((m) => Number(m[1]));

test("a library that fits is one request, checked like any other answer", async () => {
  const lib = library(20, 2);
  const prompts = [];
  const r = await rework({
    lib,
    sent: [2],
    request: "Three songs",
    ask: async (p) => {
      prompts.push(p);
      return `Three from the second list.\n\`\`\`json\n${JSON.stringify({ library: lib.code, playlists: [{ name: "Three", tracks: "11-13,500,2" }] })}\n\`\`\``;
    },
  });
  assert.equal(requestCount(lib, [2]), 1);
  assert.deepEqual(tableNumbers(prompts[0]), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.deepEqual(r.playlists, [{ name: "Three", tracks: [11, 12, 13] }]);
  assert.equal(r.unknown, 2);
  assert.equal(r.summary, "Three from the second list.");
});

test("asking for a change sends the playlists so far", async () => {
  const lib = library(10);
  let prompt;
  await rework({
    lib,
    sent: [1],
    request: "Shorter",
    previous: [{ name: "Mine", tracks: [1, 2, 3, 7] }],
    ask: async (p) => ((prompt = p), JSON.stringify({ library: lib.code, playlists: [{ name: "Mine", tracks: "1" }] })),
  });
  assert.match(prompt, /so far.*"name":"Mine","tracks":"1-3,7"/);
});

test("a big library is planned from a sample, then sorted in batches that cover every track once", async () => {
  const lib = library(5200, 13);
  const sent = allPlaylists(lib);
  const batches = [];
  const steps = [];
  let running = 0;
  let most = 0;
  const ask = async (p) => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 1));
    running--;
    if (p.includes("too big to show at once")) {
      assert.equal(tableNumbers(p).length, 300);
      return `Split in two.\n${JSON.stringify({
        library: lib.code,
        playlists: [
          { name: "Odd", about: "odd ones", tracks: "1,2,3", sort: ["-energy"] },
          { name: "Even", about: "even ones" },
          { name: "Fast", where: [["bpm", ">=", 149]] },
        ],
      })}`;
    }
    const n = tableNumbers(p);
    batches.push(...n);
    return JSON.stringify({ 1: n.filter((x) => x % 2).join(","), 2: n.filter((x) => x % 2 === 0).join(",") });
  };
  const r = await rework({ lib, sent, request: "Odd and even", ask, onStep: (d, t) => steps.push([d, t]) });
  assert.equal(requestCount(lib, sent), 12);
  assert.deepEqual(batches.sort((a, b) => a - b), lib.tracks.map((t) => t.n));
  assert.ok(most <= 2);
  assert.deepEqual(steps.at(-1), [12, 12]);
  assert.deepEqual(r.playlists.map((p) => [p.name, p.tracks.length]), [["Odd", 2600], ["Even", 2600], ["Fast", 104]]);
  assert.equal(r.unused, 0);
  assert.equal(lib.tracks[r.playlists[0].tracks[0] - 1].energy, 0.98);
});

test("a big library that rules can answer takes one request", async () => {
  const lib = library(ONE_REQUEST_TRACKS + 100);
  let asked = 0;
  const r = await rework({
    lib,
    sent: [1],
    request: "Sort by tempo",
    ask: async () => (asked++, JSON.stringify({ playlists: [{ name: "List 1", sort: ["bpm"] }] })),
  });
  assert.equal(asked, 1);
  assert.equal(r.playlists[0].tracks.length, ONE_REQUEST_TRACKS + 100);
});

test("a cut-off reply says so", async () => {
  await assert.rejects(rework({ lib: library(2000), sent: [1], request: "x", ask: async () => '{"playlists": [{"na' }), AiError);
});

test("the example shown on opening uses each example track once", async () => {
  const src = await readFile(new URL("../claude-page/page.js", import.meta.url), "utf8");
  const numbers = [...src.matchAll(/tracks: \[([\d, ]+)\]/g)].flatMap((m) => m[1].split(",").map(Number));
  assert.deepEqual(numbers.sort((a, b) => a - b), Array.from({ length: 30 }, (_, i) => i + 1));
});

test("the site links to the Claude page and always offers a chat beside it", async () => {
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), "utf8");
  assert.match(await read("docs/js/app.js"), /const CLAUDE_PAGE = "https:\/\/claude\.ai\/artifact\/\w+";/);
  for (const f of ["docs/index.html", "claude-page/index.html"]) assert.match(await read(f), /href="https:\/\/claude\.ai\/new"/);
});
