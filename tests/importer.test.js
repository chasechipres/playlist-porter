import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCsv } from "../docs/js/csv.js";
import { PLAYLIST_CAP, applyPlan, importCsv, mergeWithExisting, planCsv, reportCsv, splitParts } from "../docs/js/importer.js";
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

/** A FakeClient that already owns playlists, plus the `owned` list for them. */
function withExisting(entries) {
  const client = new FakeClient();
  const owned = entries.map(([name, items], i) => {
    const id = `old${i}`;
    client.playlists[id] = { name, public: false, items: [...items] };
    return { id, name, external_urls: { spotify: `https://open.spotify.com/playlist/${id}` } };
  });
  return { client, owned };
}

test("replaces the tracks of an owned playlist with the same name", async () => {
  const { client, owned } = withExisting([["Road Trip", [uri(90), uri(91)]]]);
  const text = csv([[uri(1), "A", "X", "", ""], [uri(2), "B", "X", "", ""]]);
  const { created, updated } = await importCsv("Road Trip.csv", text, client, { mode: "replace", owned });
  assert.deepEqual(created, []);
  assert.deepEqual(updated.map((u) => [u.name, u.id, u.count]), [["Road Trip", "old0", 2]]);
  assert.deepEqual(client.playlists.old0.items, [uri(1), uri(2)]);
  assert.deepEqual(Object.keys(client.playlists), ["old0"]); // nothing new created
});

test("replace sends the first 100 with PUT and appends the rest", async () => {
  const { client, owned } = withExisting([["big", [uri(999)]]]);
  const text = csv(Array.from({ length: 250 }, (_, i) => [uri(i), `T${i}`, "A", "", ""]));
  await importCsv("big.csv", text, client, { mode: "replace", owned });
  assert.deepEqual(client.addCalls, ["replace 100", 100, 50]);
  assert.deepEqual(client.playlists.old0.items, Array.from({ length: 250 }, (_, i) => uri(i)));
});

test("creates a new playlist when no name matches, and remembers it", async () => {
  const { client, owned } = withExisting([["Other", [uri(9)]]]);
  const text = csv([[uri(1), "A", "X", "", ""]]);
  const first = await importCsv("New.csv", text, client, { owned });
  assert.deepEqual(first.created.map((c) => c.name), ["New"]);
  assert.deepEqual(client.playlists.old0.items, [uri(9)]); // untouched
  const second = await importCsv("New.csv", csv([[uri(2), "B", "X", "", ""]]), client, { mode: "replace", owned });
  assert.deepEqual([second.created.length, second.updated.length], [0, 1]);
  assert.deepEqual(client.playlists[first.created[0].id].items, [uri(2)]);
});

test("Road_Trip.csv updates the playlist named 'Road Trip', keeping its real name", async () => {
  const { client, owned } = withExisting([["Road Trip", [uri(90)]]]);
  const { created, updated } = await importCsv("Road_Trip.csv", csv([[uri(1), "A", "X", "", ""]]), client, { mode: "replace", owned });
  assert.deepEqual(created, []);
  assert.deepEqual(updated.map((u) => [u.name, u.id]), [["Road Trip", "old0"]]);
  assert.deepEqual(client.playlists.old0.items, [uri(1)]);
});

test("a new playlist from Road_Trip.csv is named 'Road Trip' by default", async () => {
  const client = new FakeClient();
  const { created } = await importCsv("Road_Trip.csv", csv([[uri(1), "A", "X", "", ""]]), client);
  assert.deepEqual(created.map((c) => c.name), ["Road Trip"]);
  assert.equal(client.playlists.pl0.name, "Road Trip");
});

test("an edited name is used for a new playlist, and for matching", async () => {
  const client = new FakeClient();
  await importCsv("Road_Trip.csv", csv([[uri(1), "A", "X", "", ""]]), client, { name: "  Summer Drive " });
  assert.equal(client.playlists.pl0.name, "Summer Drive");
  const { client: c2, owned } = withExisting([["Summer Drive", [uri(9)]]]);
  const { updated } = await importCsv("Road_Trip.csv", csv([[uri(2), "B", "X", "", ""]]), c2, { owned, name: "Summer_Drive" });
  assert.deepEqual(updated.map((u) => u.name), ["Summer Drive"]);
});

test("several loose matches and no exact one: skipped, not guessed", async () => {
  const { client, owned } = withExisting([["Road_Trip", [uri(8)]], ["Road  Trip", [uri(9)]]]);
  const logs = [];
  const { created, updated, ambiguous } = await importCsv("Road_Trip.csv", csv([[uri(1), "A", "X", "", ""]]), client, {
    owned,
    log: (t) => logs.push(t),
  });
  assert.deepEqual([created.length, updated.length], [0, 0]);
  assert.deepEqual(ambiguous.map((a) => [a.name, a.candidates.map((p) => p.id)]), [["Road Trip", ["old0", "old1"]]]);
  assert.match(logs.at(-1), /several of your playlists match \('Road_Trip', 'Road {2}Trip'\)/);
  assert.deepEqual([client.playlists.old0.items, client.playlists.old1.items], [[uri(8)], [uri(9)]]);
});

test("the user's choice settles an ambiguous match, or creates a new one", async () => {
  const { client, owned } = withExisting([["Road_Trip", [uri(8)]], ["Road  Trip", [uri(9)]]]);
  const text = csv([[uri(1), "A", "X", "", ""]]);
  const picked = await importCsv("Road_Trip.csv", text, client, { mode: "replace", owned, choice: { playlist: owned[1] } });
  assert.deepEqual(picked.updated.map((u) => u.id), ["old1"]);
  assert.deepEqual(client.playlists.old1.items, [uri(1)]);
  const fresh = await importCsv("Road_Trip.csv", text, client, { owned, choice: "new" });
  assert.deepEqual(fresh.created.map((c) => c.name), ["Road Trip"]);
  assert.deepEqual(client.playlists.old0.items, [uri(8)]); // untouched throughout
});

test("each part of a split playlist is matched by its own name", async () => {
  const { client, owned } = withExisting([["Huge (Part 2 of 2)", [uri(99_999)]]]);
  const text = csv(Array.from({ length: 10_001 }, (_, i) => [uri(i), `T${i}`, "A", "", ""]));
  const { created, updated } = await importCsv("Huge.csv", text, client, { mode: "replace", owned });
  assert.deepEqual(created.map((c) => c.name), ["Huge (Part 1 of 2)"]);
  assert.deepEqual(updated.map((u) => u.name), ["Huge (Part 2 of 2)"]);
  assert.deepEqual(client.playlists.old0.items, [uri(10_000)]);
});

test("an existing playlist is left alone when nothing is importable", async () => {
  const { client, owned } = withExisting([["e", [uri(5)]]]);
  const { updated } = await importCsv("e.csv", csv([["spotify:local:a:b:c:1", "L", "", "", ""]]), client, { owned });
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

// ---------- Safe updates: keep songs added since the export ----------

const item = (u, addedAt = null, local = false) => ({ uri: u, addedAt, local });
const EXPORT = Date.UTC(2026, 10, 1);
const BEFORE = EXPORT - 86_400_000;
const AFTER = EXPORT + 86_400_000;

test("keep: songs added after the export go after the CSV's tracks", () => {
  const current = [item(uri(1), BEFORE), item(uri(50), AFTER), item(uri(60), BEFORE)];
  const m = mergeWithExisting([uri(2), uri(1)], current, { fileTime: EXPORT });
  assert.deepEqual(m.uris, [uri(2), uri(1), uri(50)]);
  assert.deepEqual(m.kept, [uri(50)]);
  assert.equal(m.removed, 1); // uri(60): added before the export, and not in the CSV
  assert.equal(m.added, 1); // uri(2) is new to the playlist
});

test("keep is the default mode", () => {
  const m = mergeWithExisting([uri(1)], [item(uri(50), AFTER)], { fileTime: EXPORT });
  assert.deepEqual(m.kept, [uri(50)]);
});

test("replace: the playlist becomes exactly the CSV", () => {
  const current = [item(uri(1), BEFORE), item(uri(50), AFTER), item(uri(51))];
  const m = mergeWithExisting([uri(1)], current, { mode: "replace", fileTime: EXPORT });
  assert.deepEqual(m.uris, [uri(1)]);
  assert.deepEqual([m.kept, m.removed], [[], 2]);
});

test("unknown dates are kept, the safe choice", () => {
  const noDate = mergeWithExisting([uri(1)], [item(uri(50), null)], { fileTime: EXPORT });
  const noFileTime = mergeWithExisting([uri(1)], [item(uri(51), BEFORE)], {});
  assert.deepEqual(noDate.kept, [uri(50)]);
  assert.deepEqual(noFileTime.kept, [uri(51)]);
});

test("local files are removed (the API can't add them back) and counted", () => {
  const m = mergeWithExisting([uri(1)], [item("spotify:local:a:b:c:1", AFTER, true), item(null, AFTER, true)], { fileTime: EXPORT });
  assert.deepEqual(m.uris, [uri(1)]);
  assert.deepEqual([m.removed, m.removedLocal], [2, 2]);
});

test("kept songs aren't duplicated, and stop at the 10,000 cap", () => {
  const dupes = mergeWithExisting([uri(1)], [item(uri(50), AFTER), item(uri(50), AFTER)], { fileTime: EXPORT });
  assert.deepEqual([dupes.kept, dupes.removed], [[uri(50)], 1]);
  const full = Array.from({ length: PLAYLIST_CAP - 1 }, (_, i) => uri(i));
  const capped = mergeWithExisting(full, [item(uri(20_001), AFTER), item(uri(20_002), AFTER)], { fileTime: EXPORT });
  assert.equal(capped.uris.length, PLAYLIST_CAP);
  assert.deepEqual([capped.kept, capped.removed], [[uri(20_001)], 1]);
});

test("importing into an existing playlist keeps newer songs by default", async () => {
  const { client, owned } = withExisting([["Road Trip", [uri(90), uri(91)]]]);
  client.addedAt = { [uri(90)]: BEFORE, [uri(91)]: AFTER };
  const { updated } = await importCsv("Road Trip.csv", csv([[uri(1), "A", "X", "", ""]]), client, { owned, fileTime: EXPORT });
  assert.deepEqual(client.playlists.old0.items, [uri(1), uri(91)]);
  assert.deepEqual(updated.map((u) => [u.count, u.kept, u.removed]), [[2, 1, 1]]);
});

// ---------- Planning: read-only, then apply ----------

test("planning writes nothing and reports what will change", async () => {
  const { client, owned } = withExisting([["Road Trip", [uri(90), uri(91)]]]);
  client.addedAt = { [uri(90)]: BEFORE, [uri(91)]: AFTER };
  client.searchResults = { B: { uri: uri(2), name: "B (Remastered)", artists: "Y, Z" } };
  const text = csv([[uri(1), "A", "X", "", ""], ["", "B", "Y;Z", "", ""], ["", "Gone", "Q", "", ""]]);
  const plan = await planCsv("Road Trip.csv", text, client, { owned, fileTime: EXPORT });
  assert.deepEqual(client.addCalls, []);
  assert.deepEqual(client.playlists.old0.items, [uri(90), uri(91)]);
  assert.equal(client.itemReads, 1);
  const [part] = plan.parts;
  assert.equal(part.action, "update");
  assert.deepEqual(part.uris, [uri(1), uri(2), uri(91)]);
  assert.deepEqual([part.added, part.kept.length, part.removed, part.before], [2, 1, 1, 2]);
  assert.deepEqual(
    plan.searched.map((s) => [s.row.row, s.row.name, s.match?.name ?? null, s.match?.artists ?? null]),
    [[3, "B", "B (Remastered)", "Y, Z"], [4, "Gone", null, null]]
  );
  assert.deepEqual(plan.skipped.map((s) => s.row), [4]);
});

test("a new playlist's plan doesn't read any playlist", async () => {
  const client = new FakeClient();
  const plan = await planCsv("New.csv", csv([[uri(1), "A", "X", "", ""]]), client, { owned: [] });
  assert.deepEqual(plan.parts.map((p) => [p.action, p.name, p.uris]), [["create", "New", [uri(1)]]]);
  assert.equal(client.itemReads, undefined);
  assert.deepEqual(plan.searched, []);
});

test("applying a plan returns links and counts for the results screen", async () => {
  const { client, owned } = withExisting([["Road Trip", [uri(90)]]]);
  client.addedAt = { [uri(90)]: AFTER };
  const a = await planCsv("Road Trip.csv", csv([[uri(1), "A", "X", "", ""]]), client, { owned, fileTime: EXPORT });
  const b = await planCsv("Fresh.csv", csv([[uri(2), "B", "X", "", ""]]), client, { owned });
  const ra = await applyPlan(a, client, { owned });
  const rb = await applyPlan(b, client, { owned });
  assert.deepEqual(ra.updated, [{ name: "Road Trip", id: "old0", url: "https://open.spotify.com/playlist/old0", count: 2, kept: 1, removed: 0 }]);
  assert.deepEqual(rb.created.map((c) => [c.name, c.count, c.kept, c.removed, !!c.url]), [["Fresh", 1, 0, 0, true]]);
});

test("two plans creating the same name: the second updates the first's playlist", async () => {
  const client = new FakeClient();
  const owned = [];
  const p1 = await planCsv("Mix.csv", csv([[uri(1), "A", "X", "", ""]]), client, { owned });
  const p2 = await planCsv("Mix.csv", csv([[uri(2), "B", "X", "", ""]]), client, { owned });
  await applyPlan(p1, client, { owned });
  const r2 = await applyPlan(p2, client, { owned });
  assert.deepEqual([r2.created.length, r2.updated.length], [0, 1]);
  assert.deepEqual(Object.keys(client.playlists), ["pl0"]);
  assert.deepEqual(client.playlists.pl0.items, [uri(2)]);
});
