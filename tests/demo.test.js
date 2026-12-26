import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { buildLibrary, linkHash, promptText, readAnswer, readLink, readPrompt } from "../docs/js/ai.js";
import { DemoSpotify, demoUri, exampleFor } from "../docs/js/demo.js";
import { applyPlan, planCsv } from "../docs/js/importer.js";

const sample = () => readFile(new URL("../docs/sample/Sunset_Drive.csv", import.meta.url), "utf8");

test("demo URIs are stable, valid track URIs", () => {
  const a = demoUri("Redline", "Copper Saints");
  assert.match(a, /^spotify:track:[A-Za-z0-9]{22}$/);
  assert.equal(a, demoUri("Redline", "Copper Saints"));
  assert.notEqual(a, demoUri("Redline", "Someone Else"));
});

test("the example imports end to end against the pretend Spotify", async () => {
  const api = new DemoSpotify();
  const text = await sample();
  const owned = await api.ownedPlaylists();
  const plan = await planCsv("Sunset_Drive.csv", text, api, { owned, flowStart: null });
  assert.equal(plan.parts.length, 1);
  assert.equal(plan.parts[0].action, "create");
  assert.equal(plan.parts[0].uris.length, 16);
  assert.equal(plan.searched.length, 16);
  assert.ok(plan.searched.every((s) => s.match));
  assert.deepEqual(plan.skipped, []);

  const result = await applyPlan(plan, api, { owned });
  assert.deepEqual(result.created.map((c) => [c.name, c.count, c.url]), [["Sunset Drive", 16, ""]]);
  assert.equal([...api.playlists.values()][0].items.length, 16);
  // Flow order is what was written.
  const first = [...api.playlists.values()][0].items[0].uri;
  assert.equal(first, demoUri("Low Sun Static", "Mira Vale"));
});

test("the demo's picker offers the match first, and other tracks", async () => {
  const api = new DemoSpotify();
  const row = { name: "Redline", firstArtist: "Copper Saints", album: "Beacon" };
  const choices = await api.trackChoices(row);
  assert.deepEqual(choices[0], await api.searchTrack(row));
  assert.equal(new Set(choices.map((c) => c.uri)).size, 3);
});

test("running the demo again updates the playlist it made", async () => {
  const api = new DemoSpotify();
  const text = await sample();
  let owned = await api.ownedPlaylists();
  await applyPlan(await planCsv("Sunset_Drive.csv", text, api, { owned }), api, { owned });

  owned = await api.ownedPlaylists();
  const plan = await planCsv("Sunset_Drive.csv", text, api, { owned, mode: "replace" });
  assert.equal(plan.parts[0].action, "update");
  assert.equal(plan.parts[0].added, 0);
  assert.equal(plan.parts[0].removed, 0);
  const result = await applyPlan(plan, api, { owned });
  assert.deepEqual(result.updated.map((u) => u.name), ["Sunset Drive"]);
  assert.equal(api.playlists.size, 1);
});

test("the pretend Spotify keeps Spotify's 100-item batch limit", async () => {
  const api = new DemoSpotify();
  const { id } = await api.createPlaylist("x", false);
  await assert.rejects(api.addItems(id, Array(101).fill(demoUri("a"))), RangeError);
});

test("delay paces calls through the injected sleep", async () => {
  const waits = [];
  const api = new DemoSpotify({ delay: 40, sleep: async (ms) => waits.push(ms) });
  await api.searchTrack({ name: "A", firstArtist: "B" });
  await api.ownedPlaylists();
  assert.deepEqual(waits, [40, 40]);
});

test("a link made from either bundled example finds its files again and loads", async () => {
  const read = (name) => readFile(new URL(`../docs/sample/${name}`, import.meta.url), "utf8");
  for (const names of [["Sunset_Drive"], ["Rainy_Sunday", "Sunset_Drive"]]) {
    // What the Claude page has: the CSVs, or the table this page copied.
    const files = await Promise.all(names.map(async (n) => ({ name: n.replace("_", " "), text: await read(`${n}.csv`) })));
    const { lib, sent } = readPrompt(promptText(buildLibrary(files), "Sort by energy"));
    const made = readAnswer({ library: lib.code, playlists: [{ name: "Sorted", sort: ["energy"] }] }, lib, sent);
    const link = await readLink(await linkHash(lib, sent, made.playlists));

    const example = await exampleFor(link.answer.library, read);
    assert.deepEqual(example.map((f) => f.fileName), names.map((n) => `${n}.csv`));
    assert.deepEqual(readAnswer(link.answer, buildLibrary(example), link.sent).playlists, made.playlists);
  }
  assert.equal(await exampleFor("somethingelse", read), null);
  assert.equal(await exampleFor("x", async () => { throw new Error("offline"); }), null);
});
