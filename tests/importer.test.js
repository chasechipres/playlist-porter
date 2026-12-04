import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCsv } from "../docs/js/csv.js";
import { importCsv, playlistName, playlistsByName, reportCsv, splitParts } from "../docs/js/importer.js";
import { FakeClient, csv, uri } from "./helpers.js";

test("keeps CSV order and mixes in search results", async () => {
  const text = csv([
    [uri(1), "A", "X", "", ""],
    ["", "B", "Y;Z", "", ""], // resolved by search
    [uri(3), "C", "Z", "", ""],
  ]);
  const client = new FakeClient({ B: uri(2) });
  const { created, skipped } = await importCsv("Road Trip.csv", text, client);
  assert.deepEqual(skipped, []);
  assert.deepEqual(created.map((c) => c.name), ["Road Trip"]);
  assert.deepEqual(client.playlists.pl0.items, [uri(1), uri(2), uri(3)]);
  assert.deepEqual(client.searches, [["B", "Y"]]);
});

test("private by default, public on request", async () => {
  const text = csv([[uri(1), "A", "X", "", ""]]);
  const c1 = new FakeClient();
  const c2 = new FakeClient();
  await importCsv("p.csv", text, c1);
  await importCsv("p.csv", text, c2, { isPublic: true });
  assert.equal(c1.playlists.pl0.public, false);
  assert.equal(c2.playlists.pl0.public, true);
});

test("skips local, unmatched, invalid and empty rows", async () => {
  const text = csv([
    ["spotify:local:Artist:Album:Song:123", "Local", "Me", "", ""],
    ["", "Nowhere", "Nobody", "", ""],
    ["not-a-uri", "Bad", "X", "", ""],
    ["", "", "", "", ""],
    [uri(1), "Good", "X", "", ""],
  ]);
  const { created, skipped } = await importCsv("s.csv", text, new FakeClient());
  assert.equal(created[0].count, 1);
  assert.deepEqual(
    skipped.map((s) => [s.row, s.reason]),
    [
      [2, "local file (not on Spotify)"],
      [3, "no search match"],
      [4, "unrecognised URI"],
      [5, "no URI and no track name"],
    ]
  );
});

test("no playlist when nothing is importable", async () => {
  const client = new FakeClient();
  const { created, skipped } = await importCsv("e.csv", csv([["spotify:local:a:b:c:1", "L", "", "", ""]]), client);
  assert.deepEqual(created, []);
  assert.deepEqual(client.playlists, {});
  assert.equal(skipped.length, 1);
});

test("adds in batches of 100, in order", async () => {
  const text = csv(Array.from({ length: 250 }, (_, i) => [uri(i), `T${i}`, "A", "", ""]));
  const client = new FakeClient();
  await importCsv("big.csv", text, client);
  assert.deepEqual(client.addCalls, [100, 100, 50]);
  assert.deepEqual(client.playlists.pl0.items, Array.from({ length: 250 }, (_, i) => uri(i)));
});

test("splits over 10,000 tracks into parts", async () => {
  const text = csv(Array.from({ length: 10_001 }, (_, i) => [uri(i), `T${i}`, "A", "", ""]));
  const client = new FakeClient();
  const { created } = await importCsv("Huge.csv", text, client);
  assert.deepEqual(
    created.map((c) => [c.name, c.count]),
    [
      ["Huge (Part 1 of 2)", 10_000],
      ["Huge (Part 2 of 2)", 1],
    ]
  );
  assert.deepEqual(client.playlists.pl1.items, [uri(10_000)]);
});

test("exactly the cap is a single playlist", () => {
  const uris = [uri(0), uri(1), uri(2), uri(3)];
  assert.deepEqual(splitParts("N", uris, 4), [["N", uris]]);
  assert.deepEqual(
    splitParts("N", [...uris, uri(9)], 4).map(([n]) => n),
    ["N (Part 1 of 2)", "N (Part 2 of 2)"]
  );
});

test("playlist name is the file name without .csv", () => {
  assert.equal(playlistName("Road Trip.CSV"), "Road Trip");
  assert.equal(playlistName("a.b.csv"), "a.b");
});

/** A FakeClient that already owns playlists, plus the `existing` map for them. */
function withExisting(entries) {
  const client = new FakeClient();
  const owned = entries.map(([name, items], i) => {
    const id = `old${i}`;
    client.playlists[id] = { name, public: false, items: [...items] };
    return { id, name, external_urls: { spotify: `https://open.spotify.com/playlist/${id}` } };
  });
  return { client, existing: playlistsByName(owned) };
}

test("replaces the tracks of an owned playlist with the same name", async () => {
  const { client, existing } = withExisting([["Road Trip", [uri(90), uri(91)]]]);
  const text = csv([[uri(1), "A", "X", "", ""], [uri(2), "B", "X", "", ""]]);
  const { created, updated } = await importCsv("Road Trip.csv", text, client, { existing });
  assert.deepEqual(created, []);
  assert.deepEqual(updated.map((u) => [u.name, u.id, u.count]), [["Road Trip", "old0", 2]]);
  assert.deepEqual(client.playlists.old0.items, [uri(1), uri(2)]);
  assert.deepEqual(Object.keys(client.playlists), ["old0"]); // nothing new created
});

test("replace sends the first 100 with PUT and appends the rest", async () => {
  const { client, existing } = withExisting([["big", [uri(999)]]]);
  const text = csv(Array.from({ length: 250 }, (_, i) => [uri(i), `T${i}`, "A", "", ""]));
  await importCsv("big.csv", text, client, { existing });
  assert.deepEqual(client.addCalls, ["replace 100", 100, 50]);
  assert.deepEqual(client.playlists.old0.items, Array.from({ length: 250 }, (_, i) => uri(i)));
});

test("creates a new playlist when no name matches, and remembers it", async () => {
  const { client, existing } = withExisting([["Other", [uri(9)]]]);
  const text = csv([[uri(1), "A", "X", "", ""]]);
  const first = await importCsv("New.csv", text, client, { existing });
  assert.deepEqual(first.created.map((c) => c.name), ["New"]);
  assert.deepEqual(client.playlists.old0.items, [uri(9)]); // untouched
  const second = await importCsv("New.csv", csv([[uri(2), "B", "X", "", ""]]), client, { existing });
  assert.deepEqual([second.created.length, second.updated.length], [0, 1]);
  assert.deepEqual(client.playlists[first.created[0].id].items, [uri(2)]);
});

test("names match exactly, and the first of duplicate names wins", () => {
  const byName = playlistsByName([
    { id: "a", name: "Mix" },
    { id: "b", name: "Mix" },
    { id: "c", name: "mix" },
  ]);
  assert.equal(byName.get("Mix").id, "a");
  assert.equal(byName.get("mix").id, "c");
});

test("each part of a split playlist is matched by its own name", async () => {
  const { client, existing } = withExisting([["Huge (Part 2 of 2)", [uri(99_999)]]]);
  const text = csv(Array.from({ length: 10_001 }, (_, i) => [uri(i), `T${i}`, "A", "", ""]));
  const { created, updated } = await importCsv("Huge.csv", text, client, { existing });
  assert.deepEqual(created.map((c) => c.name), ["Huge (Part 1 of 2)"]);
  assert.deepEqual(updated.map((u) => u.name), ["Huge (Part 2 of 2)"]);
  assert.deepEqual(client.playlists.old0.items, [uri(10_000)]);
});

test("an existing playlist is left alone when nothing is importable", async () => {
  const { client, existing } = withExisting([["e", [uri(5)]]]);
  const { updated } = await importCsv("e.csv", csv([["spotify:local:a:b:c:1", "L", "", "", ""]]), client, { existing });
  assert.deepEqual(updated, []);
  assert.deepEqual(client.playlists.old0.items, [uri(5)]);
});

const FLOW_HEADER = ["Track URI", "Track Name", "Artist Name(s)", "Tempo", "Key", "Mode"];

test("flow order reorders before import; off by default", async () => {
  const text = csv(
    [
      [uri(1), "far", "X", "90", "0", "1"],
      [uri(2), "start", "X", "120", "9", "0"],
      [uri(3), "no data", "X", "", "", ""],
      [uri(4), "next", "X", "121", "0", "1"],
    ],
    FLOW_HEADER
  );
  const plain = new FakeClient();
  await importCsv("f.csv", text, plain);
  assert.deepEqual(plain.playlists.pl0.items, [uri(1), uri(2), uri(3), uri(4)]);

  const flowed = new FakeClient();
  const logs = [];
  await importCsv("f.csv", text, flowed, { flowStart: 3, log: (t) => logs.push(t) });
  assert.deepEqual(flowed.playlists.pl0.items, [uri(2), uri(4), uri(1), uri(3)]);
  assert.match(logs[0], /1 row\(s\) without tempo or key/);
});

test("flow order without Tempo/Key columns keeps CSV order and says so", async () => {
  const client = new FakeClient();
  const logs = [];
  await importCsv("p.csv", csv([[uri(1), "A", "X", "", ""], [uri(2), "B", "X", "", ""]]), client, {
    flowStart: null,
    log: (t) => logs.push(t),
  });
  assert.deepEqual(client.playlists.pl0.items, [uri(1), uri(2)]);
  assert.match(logs[0], /kept CSV order/);
});

test("report CSV round-trips, quoting commas", async () => {
  const text = csv([["spotify:local:a:b:c:1", "Local, Live", "Me", "", ""]]);
  const { skipped } = await importCsv("s.csv", text, new FakeClient());
  assert.deepEqual(parseCsv(reportCsv(skipped)), [
    ["file", "row", "track_name", "artists", "uri", "reason"],
    ["s.csv", "2", "Local, Live", "Me", "spotify:local:a:b:c:1", "local file (not on Spotify)"],
  ]);
});
