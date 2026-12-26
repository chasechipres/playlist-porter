import assert from "node:assert/strict";
import { test } from "node:test";

import { importCsv, spotifyUri } from "../docs/js/importer.js";
import { FakeClient, csv, uri } from "./helpers.js";

test("links and URIs with a share code are added exactly, without a search", async () => {
  const id = uri(7).split(":")[2];
  for (const text of [
    uri(7),
    `${uri(7)}?si=abc123`,
    `https://open.spotify.com/track/${id}`,
    `https://open.spotify.com/intl-de/track/${id}?si=abc123&utm_source=copy-link`,
    `open.spotify.com/track/${id}/`,
  ]) {
    assert.equal(spotifyUri(text), uri(7), text);
  }
  assert.equal(spotifyUri(`https://open.spotify.com/episode/${id}`), uri(7, "episode"));
  for (const text of [`https://open.spotify.com/album/${id}`, `https://example.com/track/${id}`, `${uri(7)}x`, "spotify:track:short", ""]) {
    assert.equal(spotifyUri(text), null, text);
  }
  const client = new FakeClient();
  await importCsv("l.csv", csv([[`https://open.spotify.com/track/${id}?si=x`, "A", "X", "", ""]]), client);
  assert.deepEqual([client.playlists.pl0.items, client.searches], [[uri(7)], []]);
});
