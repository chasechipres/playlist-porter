// Dropped connections, waits, timeouts and cancelling.
import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchText } from "../docs/js/auth.js";
import { SpotifyClient } from "../docs/js/spotify.js";
import { FakeAuth, fakeFetch, uri } from "./helpers.js";

function make(responses, opts = {}) {
  const fetch = fakeFetch(responses);
  const sleeps = [];
  const client = new SpotifyClient(new FakeAuth(), { fetch, sleep: async (s) => sleeps.push(s), ...opts });
  return { client, fetch, sleeps };
}
const track = (u, name, artists, album = "") => ({ uri: u, name, artists: artists.map((a) => ({ name: a })), album: { name: album } });

test("Retry-After given as a date waits until then", async () => {
  const { client, sleeps } = make([[429, null, { "retry-after": new Date(Date.now() + 90_000).toUTCString() }], [200, {}], [429, null, { "retry-after": "soon" }], [200, {}]]);
  await client.request("GET", "/me");
  assert.ok(sleeps[0] >= 88 && sleeps[0] <= 91, `waited ${sleeps[0]}`);
  await client.request("GET", "/me");
  assert.equal(sleeps[1], 5);
});

/** A client whose first `failures` requests never reach Spotify. */
function flaky(failures, opts = {}) {
  const { client, fetch, sleeps } = make([[200, { id: "me" }]], opts);
  let n = 0;
  client._fetch = async (...args) => {
    if (++n <= failures) throw new TypeError("Failed to fetch");
    return fetch(...args);
  };
  return { client, sleeps, calls: () => n };
}

test("a read is repeated when the connection drops, then gives a plain message", async () => {
  const waits = [];
  const ok = flaky(2, { onWait: (s, why) => waits.push(why) });
  assert.deepEqual(await ok.client.request("GET", "/me"), { id: "me" });
  assert.deepEqual([ok.sleeps, waits], [[2, 4], ["failed", "failed"]]);
  const down = flaky(99);
  await assert.rejects(down.client.request("GET", "/me"), /^Error: Couldn't reach Spotify\. Check your internet connection/);
  assert.equal(down.calls(), 4);
});

test("a write isn't repeated when the connection drops: it may have got through", async () => {
  const { client, calls } = flaky(99);
  await assert.rejects(client.addItems("p1", [uri(1)]), /Couldn't reach Spotify/);
  await assert.rejects(client.replaceItems("p1", [uri(1)]), /Couldn't reach Spotify/);
  assert.equal(calls(), 2);
});

/** A fetch that never answers, only stops. */
const stuck = (url, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));

test("a request that gets no answer is given up", async () => {
  await assert.rejects(fetchText(stuck, "https://x/", {}, { timeout: 5 }), (e) => e.offline && /didn't answer in time/.test(e.message));
});

test("cancelling stops a request, a wait, and anything after", async () => {
  const stop = new AbortController();
  const { client } = make([], { signal: stop.signal });
  client._fetch = stuck;
  const running = client.request("GET", "/me");
  setTimeout(() => stop.abort(), 5);
  await assert.rejects(running, { name: "AbortError" });
  await assert.rejects(client.request("GET", "/me"), { name: "AbortError" });

  const later = new AbortController();
  const waiting = new SpotifyClient(new FakeAuth(), { fetch: fakeFetch([[429, null, { "retry-after": "500" }]]), signal: later.signal, onWait: () => setTimeout(() => later.abort(), 5) });
  await assert.rejects(waiting.request("GET", "/me"), { name: "AbortError" });
});

test("the same search is asked once", async () => {
  const { client, fetch } = make([[200, { tracks: { items: [track(uri(1), "Song", ["Band"])] } }]]);
  const row = { name: "Song", artists: "Band", firstArtist: "Band", album: "" };
  assert.deepEqual(await client.searchTrack(row), await client.searchTrack(row));
  assert.equal(fetch.calls.length, 1);
});
