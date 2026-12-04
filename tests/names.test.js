import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultName, matchPlaylist, nameKey, playlistName } from "../docs/js/names.js";

test("playlist name is the file name without .csv", () => {
  assert.equal(playlistName("Road Trip.CSV"), "Road Trip");
  assert.equal(playlistName("a.b.csv"), "a.b");
});

test("default name turns Exportify's underscores back into spaces", () => {
  assert.equal(defaultName("Road_Trip.csv"), "Road Trip");
  assert.equal(defaultName("Late_Night_Drive_2025.csv"), "Late Night Drive 2025");
  assert.equal(defaultName("Chill.csv"), "Chill");
  assert.equal(defaultName("Already Spaced.csv"), "Already Spaced");
});

test("name key: underscores equal spaces, Exportify's dropped characters ignored, case kept", () => {
  assert.equal(nameKey("Road_Trip"), nameKey("Road Trip"));
  assert.equal(nameKey("Road  Trip"), nameKey("Road_Trip")); // Exportify turns any run of spaces into one _
  assert.equal(nameKey("AC/DC: Hits?"), nameKey("ACDC_Hits"));
  assert.equal(nameKey(" Road Trip "), "Road Trip");
  assert.notEqual(nameKey("road trip"), nameKey("Road Trip"));
  assert.notEqual(nameKey("RoadTrip"), nameKey("Road Trip"));
});

const pl = (id, name) => ({ id, name });

test("Road_Trip matches a playlist named 'Road Trip'", () => {
  const owned = [pl("a", "Road Trip"), pl("b", "Chill")];
  assert.deepEqual(matchPlaylist(owned, "Road_Trip"), { status: "match", playlist: owned[0] });
  assert.deepEqual(matchPlaylist(owned, defaultName("Road_Trip.csv")), { status: "match", playlist: owned[0] });
});

test("a real playlist named with underscores still matches", () => {
  const owned = [pl("a", "lofi_beats")];
  assert.deepEqual(matchPlaylist(owned, "lofi_beats"), { status: "match", playlist: owned[0] });
  assert.deepEqual(matchPlaylist(owned, "lofi beats"), { status: "match", playlist: owned[0] });
});

test("Exportify's stripped characters still match the real name", () => {
  const owned = [pl("a", "AC/DC: Live")];
  assert.equal(matchPlaylist(owned, defaultName("ACDC_Live.csv")).playlist, owned[0]);
});

test("no match means a new playlist", () => {
  assert.deepEqual(matchPlaylist([pl("a", "Chill")], "Road Trip"), { status: "none" });
  assert.deepEqual(matchPlaylist([], "Road Trip"), { status: "none" });
});

test("several match: an exact name wins", () => {
  const owned = [pl("a", "Road_Trip"), pl("b", "Road Trip")];
  assert.equal(matchPlaylist(owned, "Road Trip").playlist.id, "b");
  assert.equal(matchPlaylist(owned, "Road_Trip").playlist.id, "a");
});

test("several match and none is exact: ambiguous, so the user chooses", () => {
  const owned = [pl("a", "Road_Trip"), pl("b", "Road  Trip"), pl("c", "Chill")];
  const m = matchPlaylist(owned, "Road Trip");
  assert.equal(m.status, "ambiguous");
  assert.deepEqual(m.candidates.map((p) => p.id), ["a", "b"]);
});

test("two playlists with the identical name: ambiguous, not first-wins", () => {
  const owned = [pl("a", "Mix"), pl("b", "Mix")];
  assert.equal(matchPlaylist(owned, "Mix").status, "ambiguous");
});
