import assert from "node:assert/strict";
import { test } from "node:test";

import { CsvFormatError, firstArtist, parseCsv, readRows } from "../docs/js/csv.js";
import { csv, uri } from "./helpers.js";

test("parses quotes, doubled quotes, embedded commas and newlines, CRLF", () => {
  const text = 'a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\nplain,,end\n';
  assert.deepEqual(parseCsv(text), [
    ["a", "b", "c"],
    ["x, y", 'say "hi"', "line1\nline2"],
    ["plain", "", "end"],
  ]);
});

test("strips BOM and skips blank lines", () => {
  assert.deepEqual(parseCsv("﻿Track URI\r\n\r\nx\r\n"), [["Track URI"], ["x"]]);
});

test("reads Exportify columns", () => {
  const [row] = readRows(csv([[uri(1), "Song", "Tyler, The Creator;Kali Uchis", "Album", "2017-07-21"]]));
  assert.deepEqual(row, {
    row: 2,
    uri: uri(1),
    name: "Song",
    artists: "Tyler, The Creator;Kali Uchis",
    album: "Album",
    tempo: null,
    key: null,
    mode: null,
    energy: null,
    isrc: "",
  });
  assert.equal(firstArtist(row.artists), "Tyler, The Creator");
});

test("a CSV with headings but no tracks is an error that says so", () => {
  for (const text of [csv([]), "Track URI,Track Name", "Track Name\r\n\r\n"]) {
    assert.throws(() => readRows(text, "Empty.csv"), (e) => e instanceof CsvFormatError && /^Empty\.csv: .*no tracks/.test(e.message));
  }
});

test("first artist falls back to comma separator for old exports", () => {
  assert.equal(firstArtist("A,B"), "A");
  assert.equal(firstArtist(""), "");
});

test("accepts the old 'Artist Name' column", () => {
  const [row] = readRows(csv([["", "Song", "Artist"]], ["Track URI", "Track Name", "Artist Name"]));
  assert.equal(row.artists, "Artist");
});

test("reads the full current Exportify header", () => {
  const header = (
    "Track URI,ISRC,Track Name,Album Name,Artist Name(s),Release Date,Duration (ms),Popularity,Explicit," +
    "Added By,Added At,Genres,Record Label,Danceability,Energy,Key,Loudness,Mode,Speechiness,Acousticness," +
    "Instrumentalness,Liveness,Valence,Tempo,Time Signature"
  ).split(",");
  const values = [uri(1), "USX", "Song", "Album", "A;B", "2020", "1", "1", "false", "u", "t", "trap,rage", "L", ...Array(12).fill("0.5")];
  values[header.indexOf("Key")] = "9";
  values[header.indexOf("Mode")] = "0";
  values[header.indexOf("Tempo")] = "123.987";
  values[header.indexOf("Energy")] = "0.812";
  const [row] = readRows(csv([values], header));
  assert.deepEqual([row.uri, row.name, row.album, row.artists, row.isrc], [uri(1), "Song", "Album", "A;B", "USX"]);
  assert.deepEqual([row.tempo, row.key, row.mode, row.energy], [123.987, 9, 0, 0.812]);
});

test("blank or non-numeric Tempo/Key/Mode/Energy read as null", () => {
  const [row] = readRows(csv([[uri(1), "", "n/a", "x", ""]], ["Track URI", "Tempo", "Key", "Mode", "Energy"]));
  assert.deepEqual([row.tempo, row.key, row.mode, row.energy], [null, null, null, null]);
});

test("rejects an unrelated CSV", () => {
  assert.throws(() => readRows(csv([["1", "2"]], ["a", "b"]), "x.csv"), CsvFormatError);
});

test("short rows don't crash", () => {
  const [row] = readRows("Track URI,Track Name,Artist Name(s)\r\n" + uri(1) + "\r\n");
  assert.deepEqual([row.uri, row.name, row.artists], [uri(1), "", ""]);
});

// ---------- Nothing goes missing without a word ----------

const T = "Track URI,Track Name,Artist Name(s)\n";

test("an unclosed quote is an error naming the file and line, not a short playlist", () => {
  const text = `${T}${uri(1)},One,A\n${uri(2)},"Two,A\n${uri(3)},Three,A\n`;
  assert.throws(() => readRows(text, "Mix.csv"), (e) => {
    assert.ok(e instanceof CsvFormatError);
    assert.match(e.message, /^Mix\.csv: the quote \("\) opened on line 3 isn't closed properly/);
    assert.equal(e.reason, "a quote opened on line 3 isn't closed properly");
    return true;
  });
});

test("an unclosed quote is caught even when a later quoted field closes it", () => {
  const text = `${T}${uri(1)},"One,A\n${uri(2)},Two,A\n${uri(3)},"Three, Part 2",A\n`;
  assert.throws(() => readRows(text), /opened on line 2/);
});

test("the line of a bad quote counts line breaks inside earlier fields", () => {
  assert.throws(() => readRows(`${T}${uri(1)},"One\r\nmore",A\r\n${uri(2)},"Two,A\r\n`), /opened on line 4/);
});

test("a quote inside an unquoted field is part of the text", () => {
  const rows = readRows(`${T}${uri(1)},Blue Monday 12" Mix,New Order\n${uri(2)},7" Edit,B\n`);
  assert.deepEqual(rows.map((r) => r.name), ['Blue Monday 12" Mix', '7" Edit']);
});

test("spaces around a quoted field are ignored", () => {
  assert.deepEqual(parseCsv('a, "b, c" ,d\n'), [["a", "b, c", "d"]]);
});

test("row numbers match the spreadsheet: blank rows count, a line break in a field doesn't", () => {
  const rows = readRows(`${T}\n${uri(1)},"One\nmore",A\n\n${uri(2)},Two,A\n`);
  assert.deepEqual(rows.map((r) => r.row), [3, 5]);
});

// ---------- CSVs that went through a spreadsheet or another tool ----------

test("headings match whatever their case and spacing", () => {
  const [row] = readRows(`\ufeff track uri ,TRACK NAME,Artist  Name(s),tempo\n${uri(1)},Song,Band,120\n`);
  assert.deepEqual([row.uri, row.name, row.artists, row.tempo], [uri(1), "Song", "Band", 120]);
});

test("semicolon and tab separated files are read", () => {
  for (const d of [";", "\t"]) {
    const [row] = readRows(["Track URI", "Track Name", "Artist Name(s)"].join(d) + "\n" + [uri(1), "One, Two", '"A;B"'].join(d) + "\n");
    assert.deepEqual([row.uri, row.name, row.artists], [uri(1), "One, Two", "A;B"]);
  }
});

test("a Track URL column stands in for a missing or blank Track URI", () => {
  const link = "https://open.spotify.com/track/0000000000000000000001";
  assert.equal(readRows(`Track URL,Track Name\n${link},One\n`)[0].uri, link);
  assert.deepEqual(readRows(`Track URI,Track URL\n,${link}\n${uri(2)},${link}\n`).map((r) => r.uri), [link, uri(2)]);
});
