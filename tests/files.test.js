import assert from "node:assert/strict";
import { test } from "node:test";

import { readRows } from "../docs/js/csv.js";
import { audioFeaturesWarning, collectCsvs, summarize, summaryText } from "../docs/js/files.js";
import { ZipError, unzip } from "../docs/js/zip.js";
import { csv, makeZip, uri } from "./helpers.js";

const EXPORTIFY_HEADER = ["Track URI", "Track Name", "Artist Name(s)", "Tempo", "Key", "Mode", "Energy"];
const withFeatures = (n) => csv(Array.from({ length: n }, (_, i) => [uri(i), `T${i}`, "A", "120", "9", "0", "0.5"]), EXPORTIFY_HEADER);
// What Exportify writes when Spotify returns no audio features: the header is there, the values are blank.
const blankFeatures = (n) => csv(Array.from({ length: n }, (_, i) => [uri(i), `T${i}`, "A", "", "", "", ""]), EXPORTIFY_HEADER);

const zipFile = async (entries, name = "spotify_playlists.zip") => new File([await makeZip(entries)], name);

test("unzips stored and deflated entries, keeping UTF-8 names", async () => {
  const bytes = await makeZip([
    ["Road_Trip.csv", "a,b\r\n1,2\r\n", "store"],
    ["Café_Mix.csv", "x".repeat(5000), "deflate"],
    ["folder/", ""],
  ]);
  const entries = await unzip(bytes);
  const text = new TextDecoder();
  assert.deepEqual(entries.map((e) => e.name), ["Road_Trip.csv", "Café_Mix.csv"]);
  assert.equal(text.decode(entries[0].data), "a,b\r\n1,2\r\n");
  assert.equal(text.decode(entries[1].data), "x".repeat(5000));
});

test("a file that isn't a zip gets a plain error", async () => {
  await assert.rejects(unzip(new TextEncoder().encode("Track URI\r\nspotify:track:x\r\n")), ZipError);
  await assert.rejects(unzip(new Uint8Array(0)), /Not a zip file/);
});

test("Exportify's Export All zip loads as one CSV per playlist", async () => {
  const zip = await zipFile([
    ["Road_Trip.csv", withFeatures(2), "deflate"],
    ["Chill.csv", withFeatures(3), "store"],
    ["__MACOSX/._Chill.csv", "junk"],
    ["notes.txt", "not a playlist"],
  ]);
  const { csvs, errors } = await collectCsvs([zip]);
  assert.deepEqual(errors, []);
  assert.deepEqual(csvs.map((f) => f.name), ["Chill.csv", "Road_Trip.csv"]);
  assert.equal(readRows(await csvs[1].text(), csvs[1].name).length, 2);
});

test("zips and CSVs can be dropped together", async () => {
  const zip = await zipFile([["B.csv", withFeatures(1)]]);
  const single = new File([withFeatures(1)], "A.csv");
  const other = new File(["hello"], "readme.md");
  const { csvs } = await collectCsvs([zip, single, other]);
  assert.deepEqual(csvs.map((f) => f.name), ["A.csv", "B.csv"]);
});

test("a broken or CSV-less zip is reported, and other files still load", async () => {
  const broken = new File(["not really a zip"], "broken.zip");
  const empty = await zipFile([["notes.txt", "hi"]], "empty.zip");
  const { csvs, errors } = await collectCsvs([broken, empty, new File([withFeatures(1)], "A.csv")]);
  assert.deepEqual(csvs.map((f) => f.name), ["A.csv"]);
  assert.deepEqual(errors.map((e) => e.name), ["broken.zip", "empty.zip"]);
  assert.match(errors[0].message, /Not a zip file/);
  assert.match(errors[1].message, /no CSV files inside/);
});

test("from a folder, only files directly inside it are used", async () => {
  const inFolder = (name, path) => Object.assign(new File([withFeatures(1)], name), { webkitRelativePath: path });
  const { csvs } = await collectCsvs([inFolder("A.csv", "Exports/A.csv"), inFolder("B.csv", "Exports/old/B.csv")]);
  assert.deepEqual(csvs.map((f) => f.name), ["A.csv"]);
});

test("UTF-16 and Windows-1252 files are read too, on their own or in a zip", async () => {
  const text = csv([[uri(1), "Café del Mar", "Björk"]], ["Track URI", "Track Name", "Artist Name(s)"]);
  const utf16le = Buffer.from(`\ufeff${text}`, "utf16le");
  const files = [
    new File([text], "a-utf8.csv", { lastModified: 5 }),
    new File([utf16le], "b-utf16le.csv", { lastModified: 5 }),
    new File([Buffer.from(utf16le).swap16()], "c-utf16be.csv", { lastModified: 5 }),
    new File([Buffer.from(text, "latin1")], "d-1252.csv", { lastModified: 5 }),
  ];
  const { csvs } = await collectCsvs(files);
  assert.equal(csvs[0], files[0]); // already UTF-8: left alone
  for (const f of csvs) {
    const [row] = readRows(await f.text(), f.name);
    assert.deepEqual([row.uri, row.name, row.artists, f.lastModified], [uri(1), "Café del Mar", "Björk", 5], f.name);
  }
});

const rowsOf = (text) => readRows(text);

test("summary counts playlists, tracks and the share with BPM and key", () => {
  const s = summarize([rowsOf(withFeatures(24)), rowsOf(blankFeatures(1))]);
  assert.deepEqual(s, { playlists: 2, tracks: 25, withTempoKey: 24, withEnergy: 24 });
  assert.equal(summaryText(s), "2 playlists, 25 tracks, 96% with BPM and key");
  assert.equal(summaryText({ playlists: 11, tracks: 1240, withTempoKey: 1239, withEnergy: 0 }), "11 playlists, 1,240 tracks, 99% with BPM and key");
  assert.equal(summaryText({ playlists: 1, tracks: 1, withTempoKey: 1, withEnergy: 1 }), "1 playlist, 1 track, 100% with BPM and key");
  assert.equal(summaryText({ playlists: 1, tracks: 0, withTempoKey: 0, withEnergy: 0 }), "1 playlist, 0 tracks");
});

test("no warning when Flow order is off, or the files have audio features", () => {
  const missing = summarize([rowsOf(blankFeatures(3))]);
  assert.equal(audioFeaturesWarning(missing, false), "");
  assert.equal(audioFeaturesWarning(summarize([rowsOf(withFeatures(3))]), true), "");
});

test("warns plainly when Flow order is on and audio features are blank", () => {
  const warning = audioFeaturesWarning(summarize([rowsOf(blankFeatures(3))]), true);
  assert.match(warning, /no Tempo, Key or Mode values/);
  assert.match(warning, /keep CSV order/);
  assert.match(warning, /Export again from exportify\.net/);
  assert.match(warning, /there's no setting to turn on/);
});

test("warns the same way for CSVs without the columns at all", () => {
  const plain = readRows(csv([[uri(1), "A", "X", "", ""]]));
  assert.match(audioFeaturesWarning(summarize([plain]), true), /no Tempo, Key or Mode values/);
});

test("BPM and key without Energy: says the build falls back to tempo", () => {
  const noEnergy = readRows(csv([[uri(1), "A", "X", "120", "9", "0", ""]], EXPORTIFY_HEADER));
  assert.match(audioFeaturesWarning(summarize([noEnergy]), true), /no Energy values.*by tempo/);
});

test("a few tracks without BPM or key: says they go at the end", () => {
  const s = summarize([rowsOf(withFeatures(9)), rowsOf(blankFeatures(1))]);
  assert.equal(audioFeaturesWarning(s, true), "1 track without BPM or key will go at the end of their playlists.");
});

test("CSVs from a zip take the zip's date, the export time for safe updates", async () => {
  const when = Date.UTC(2026, 10, 1);
  const zip = new File([await makeZip([["A.csv", withFeatures(1)]])], "spotify_playlists.zip", { lastModified: when });
  const { csvs } = await collectCsvs([zip]);
  assert.equal(csvs[0].lastModified, when);
});
