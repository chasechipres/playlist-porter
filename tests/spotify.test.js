import assert from "node:assert/strict";
import { test } from "node:test";

import { NotAllowlistedError, SpotifyClient, SpotifyError, notAllowlistedMessage, pickTrack, splitTitle } from "../docs/js/spotify.js";
import { FakeAuth, fakeFetch, uri } from "./helpers.js";

function make(responses, opts = {}) {
  const fetch = fakeFetch(responses);
  const sleeps = [];
  const auth = new FakeAuth();
  const client = new SpotifyClient(auth, { fetch, sleep: async (s) => sleeps.push(s), ...opts });
  return { client, fetch, sleeps, auth };
}

test("create playlist uses POST /me/playlists", async () => {
  const { client, fetch } = make([[201, { id: "p1" }]]);
  assert.deepEqual(await client.createPlaylist("Mix", false), { id: "p1" });
  const call = fetch.calls[0];
  assert.equal(call.method, "POST");
  assert.equal(call.url, "https://api.spotify.com/v1/me/playlists");
  assert.deepEqual(JSON.parse(call.body), { name: "Mix", public: false });
  assert.equal(call.headers.Authorization, "Bearer t0");
});

test("add items uses POST /playlists/{id}/items", async () => {
  const { client, fetch } = make([[201, { snapshot_id: "s" }]]);
  await client.addItems("p1", [uri(1), uri(2)]);
  assert.equal(fetch.calls[0].url, "https://api.spotify.com/v1/playlists/p1/items");
  assert.deepEqual(JSON.parse(fetch.calls[0].body), { uris: [uri(1), uri(2)] });
});

test("replace items uses PUT /playlists/{id}/items and caps at 100", async () => {
  const { client, fetch } = make([[200, { snapshot_id: "s" }]]);
  await client.replaceItems("p1", [uri(1)]);
  assert.equal(fetch.calls[0].method, "PUT");
  assert.equal(fetch.calls[0].url, "https://api.spotify.com/v1/playlists/p1/items");
  assert.deepEqual(JSON.parse(fetch.calls[0].body), { uris: [uri(1)] });
  await assert.rejects(client.replaceItems("p1", Array.from({ length: 101 }, (_, i) => uri(i))), RangeError);
});

test("owned playlists pages through /me/playlists and keeps only the user's own", async () => {
  const pl = (id, owner) => ({ id, name: id, owner: { id: owner } });
  const { client, fetch } = make([
    [200, { id: "me" }],
    [200, { items: [pl("a", "me"), pl("b", "someone"), null], next: "https://api.spotify.com/v1/me/playlists?offset=3" }],
    [200, { items: [pl("c", "me")], next: null }],
  ]);
  assert.deepEqual((await client.ownedPlaylists()).map((p) => p.id), ["a", "c"]);
  assert.equal(fetch.calls[0].url, "https://api.spotify.com/v1/me");
  const pages = fetch.calls.slice(1).map((c) => new URL(c.url));
  assert.deepEqual(pages.map((u) => u.pathname), ["/v1/me/playlists", "/v1/me/playlists"]);
  assert.deepEqual(pages.map((u) => [u.searchParams.get("limit"), u.searchParams.get("offset")]), [["50", "0"], ["50", "3"]]);
});

test("add items rejects more than 100", async () => {
  const { client } = make([]);
  await assert.rejects(client.addItems("p1", Array.from({ length: 101 }, (_, i) => uri(i))), RangeError);
});

test("retries 429 using Retry-After, defaulting to 5s", async () => {
  const { client, fetch, sleeps } = make([
    [429, null, { "Retry-After": "7" }],
    [429, null],
    [201, { snapshot_id: "s" }],
  ]);
  await client.addItems("p1", [uri(1)]);
  assert.deepEqual(sleeps, [7, 5]);
  assert.equal(fetch.calls.length, 3);
});

test("reports waits through onWait", async () => {
  const waits = [];
  const { client } = make([[429, null, { "retry-after": "3" }], [201, {}]], { onWait: (s) => waits.push(s) });
  await client.addItems("p1", [uri(1)]);
  assert.deepEqual(waits, [3]);
});

test("gives up after max retries", async () => {
  const { client, sleeps } = make(Array(3).fill([429, null, { "retry-after": "1" }]), { maxRetries: 2 });
  await assert.rejects(client.addItems("p1", [uri(1)]), /gave up/);
  assert.equal(sleeps.length, 2);
});

test("refuses a very long Retry-After instead of hanging", async () => {
  const { client, sleeps } = make([[429, null, { "retry-after": "86400" }]]);
  await assert.rejects(client.addItems("p1", [uri(1)]), /wait 86400s/);
  assert.deepEqual(sleeps, []);
});

test("POST is not retried on 5xx", async () => {
  const { client, fetch } = make([[502, null]]);
  await assert.rejects(client.addItems("p1", [uri(1)]), SpotifyError);
  assert.equal(fetch.calls.length, 1);
});

test("GET is retried on 5xx with backoff", async () => {
  const { client, sleeps } = make([[503, null], [200, { tracks: { items: [] } }]]);
  await client.request("GET", "/search", { params: { q: "x" } });
  assert.deepEqual(sleeps, [2]);
});

test("refreshes the token once on 401", async () => {
  const { client, fetch, auth } = make([[401, null], [201, { id: "p" }]]);
  await client.createPlaylist("x", false);
  assert.equal(auth.refreshes, 1);
  assert.equal(fetch.calls[1].headers.Authorization, "Bearer t1");
});

test("surfaces Spotify's error message", async () => {
  const { client } = make([[400, { error: { status: 400, message: "Invalid base62 id" } }]]);
  await assert.rejects(client.createPlaylist("x", false), /400.*Invalid base62 id/);
});

test("403 explains the User Management allowlist, keeping Spotify's message", async () => {
  const { client, fetch } = make([[403, { error: { status: 403, message: "User not registered in the Developer Dashboard" } }]]);
  await assert.rejects(client.request("GET", "/me"), (e) => {
    assert.ok(e instanceof NotAllowlistedError && e instanceof SpotifyError);
    assert.match(e.message, /403: User not registered in the Developer Dashboard/);
    assert.match(e.message, /isn't on your app's allowlist/);
    assert.match(e.message, /User Management/);
    return true;
  });
  assert.equal(fetch.calls.length, 1); // not retried
});

test("403 with no body still gets the allowlist explanation", async () => {
  const { client } = make([[403, null]]);
  await assert.rejects(client.addItems("p1", [uri(1)]), NotAllowlistedError);
  assert.equal(notAllowlistedMessage("").startsWith("Spotify refused access (403)."), true);
});

const pickMatch = (...args) => pickTrack(...args)?.uri ?? null;
const track = (u, name, artists, album = "") => ({ uri: u, name, artists: artists.map((a) => ({ name: a })), album: { name: album } });

test("search uses field filters and limit 10", async () => {
  const { client, fetch } = make([[200, { tracks: { items: [track(uri(1), "Song", ["Band"])] } }]]);
  assert.deepEqual(await client.searchTrack({ name: "Song", artists: "Band", firstArtist: "Band", album: "" }), { uri: uri(1), name: "Song", artists: "Band", album: "" });
  const url = new URL(fetch.calls[0].url);
  assert.equal(url.searchParams.get("q"), 'track:"Song" artist:"Band"');
  assert.equal(url.searchParams.get("limit"), "10");
  assert.equal(url.searchParams.get("type"), "track");
});

test("search falls back to a plain query", async () => {
  const { client, fetch } = make([
    [200, { tracks: { items: [] } }],
    [200, { tracks: { items: [track(uri(2), "Song", ["Band"])] } }],
  ]);
  assert.deepEqual(await client.searchTrack({ name: "Song", artists: "Band", firstArtist: "Band", album: "" }), { uri: uri(2), name: "Song", artists: "Band", album: "" });
  assert.equal(new URL(fetch.calls[1].url).searchParams.get("q"), "Song Band");
});

test("pickMatch requires a shared artist and prefers the same album", () => {
  const cands = [track(uri(1), "Song", ["Someone Else"]), track(uri(2), "Song", ["Band"], "Live"), track(uri(3), "Song", ["Band"], "Studio")];
  assert.equal(pickMatch(cands, "Song", "Band", "Studio"), uri(3));
  assert.equal(pickMatch(cands, "Song", "Band", ""), uri(2));
  assert.equal(pickMatch(cands.slice(0, 1), "Song", "Band", ""), null);
});

test("pickMatch handles artist names containing commas", () => {
  const cands = [track(uri(1), "See You Again", ["Tyler, The Creator"])];
  assert.equal(pickMatch(cands, "See You Again", "Tyler, The Creator;Kali Uchis", ""), uri(1));
});

test("pickMatch without an artist needs an exact name", () => {
  const cands = [track(uri(1), "Song (Remix)", ["A"]), track(uri(2), "song", ["B"])];
  assert.equal(pickMatch(cands, "Song", "", ""), uri(2));
});

test("playlistItems pages through items, reading item or track, dates and local files", async () => {
  const { client, fetch } = make([
    [200, { items: [
      { added_at: "2026-11-01T10:00:00Z", item: { uri: uri(1) } },
      { added_at: null, track: { uri: uri(2) } },
    ], next: "more" }],
    [200, { items: [
      { added_at: "2026-11-02T10:00:00Z", is_local: true, item: { uri: "spotify:local:a:b:c:1" } },
      { added_at: "2026-11-03T10:00:00Z", item: null },
    ], next: null }],
  ]);
  assert.deepEqual(await client.playlistItems("p1"), [
    { uri: uri(1), addedAt: Date.UTC(2026, 10, 1, 10), local: false },
    { uri: uri(2), addedAt: null, local: false },
    { uri: "spotify:local:a:b:c:1", addedAt: Date.UTC(2026, 10, 2, 10), local: true },
    { uri: null, addedAt: Date.UTC(2026, 10, 3, 10), local: false },
  ]);
  const urls = fetch.calls.map((c) => new URL(c.url));
  assert.deepEqual(urls.map((u) => [u.pathname, u.searchParams.get("limit"), u.searchParams.get("offset")]), [
    ["/v1/playlists/p1/items", "50", "0"],
    ["/v1/playlists/p1/items", "50", "2"],
  ]);
  assert.ok(fetch.calls.every((c) => c.method === "GET"));
});

test("search returns the matched track's name and artists, for the review", async () => {
  const { client } = make([[200, { tracks: { items: [track(uri(3), "Song (Live)", ["Band", "Guest"])] } }]]);
  assert.deepEqual(await client.searchTrack({ name: "song (live)", artists: "Band", firstArtist: "Band", album: "" }), {
    uri: uri(3),
    name: "Song (Live)",
    artists: "Band, Guest",
    album: "",
  });
});

// ---------- Matching by title, version and artist ----------

test("a title splits into the song and a note about the version", () => {
  const cases = {
    "Song": ["song", ""],
    "Song - Live": ["song", "live"],
    "Song (feat. X) - Live in Rome": ["song", "live in rome"],
    "Song ft. Y (Someone Remix)": ["song", "someone remix"],
    "Song - 2011 Remaster": ["song", ""],
    "Song (Original Mix)": ["song", ""],
    'Song - From "The Film"': ["song", ""],
    "Song (Taylor's Version)": ["song", "taylors version"],
    "(I Can't Get No) Satisfaction": ["i cant get no satisfaction", ""],
    "Concerto No. 1 - Allegro": ["concerto no 1 allegro", ""],
    "Live Forever": ["live forever", ""],
    "???": ["???", ""],
    "夜に駆ける": ["夜に駆ける", ""],
  };
  for (const [title, [base, version]] of Object.entries(cases)) assert.deepEqual(splitTitle(title), { base, version }, title);
});

test("another song by the same artist is not a match", () => {
  assert.equal(pickMatch([track(uri(1), "Something Else", ["Band"]), track(uri(2), "Song for You", ["Band"])], "Song", "Band", ""), null);
});

test("the same version wins over a live one, whatever the order or album", () => {
  const cands = [track(uri(1), "Song - Live", ["Band"], "Album"), track(uri(2), "Song - 2011 Remaster", ["Band"], "Best Of")];
  assert.equal(pickMatch(cands, "Song", "Band", "Album"), uri(2));
  assert.equal(pickMatch(cands, "Song (Live)", "Band", ""), uri(1));
});

test("only another version: matched, and marked", () => {
  assert.equal(pickTrack([track(uri(1), "Song - Live", ["Band"])], "Song", "Band", "").otherVersion, true);
  // Looking for one live take, another is closer than the studio recording.
  const cands = [track(uri(1), "Song", ["Band"]), track(uri(2), "Song - Live in Rome", ["Band"])];
  assert.equal(pickMatch(cands, "Song - Live at Wembley", "Band", ""), uri(2));
});

test("case, accents, punctuation and guests don't get in the way", () => {
  assert.equal(pickMatch([track(uri(1), "Don’t Stop & Go (feat. Guest)", ["Beyoncé"])], "DONT STOP AND GO", "Beyonce", ""), uri(1));
});

test("artists are compared as whole names", () => {
  assert.equal(pickMatch([track(uri(1), "Song", ["Air"]), track(uri(2), "Song", ["A"])], "Song", "Airborne", ""), null);
  assert.equal(pickMatch([track(uri(1), "Song", ["Beatles"])], "Song", "The Beatles", ""), uri(1));
  // Older exports: commas both separate artists and belong to names.
  assert.equal(pickMatch([track(uri(1), "Song", ["Tyler, The Creator"])], "Song", "Kali Uchis,Tyler, The Creator", ""), uri(1));
  assert.equal(pickMatch([track(uri(1), "Song", ["Kali Uchis"])], "Song", "Tyler, The Creator,Kali Uchis", ""), uri(1));
});

test("a live hit doesn't stop the plain query from finding the right version", async () => {
  const { client } = make([
    [200, { tracks: { items: [track(uri(1), "Song - Live", ["Band"])] } }],
    [200, { tracks: { items: [track(uri(2), "Song", ["Band"])] } }],
  ]);
  assert.deepEqual(await client.searchTrack({ name: "Song", artists: "Band", firstArtist: "Band", album: "" }), { uri: uri(2), name: "Song", artists: "Band", album: "" });
  const only = make([[200, { tracks: { items: [track(uri(1), "Song - Live", ["Band"])] } }], [200, { tracks: { items: [] } }]]);
  assert.equal((await only.client.searchTrack({ name: "Song", artists: "Band", firstArtist: "Band", album: "" })).note, "a different version");
});

test("an ISRC finds the exact recording first, preferring the row's album", async () => {
  const withIsrc = (t, isrc) => ({ ...t, external_ids: { isrc } });
  const { client, fetch } = make([[200, { tracks: { items: [
    withIsrc(track(uri(1), "Wrong", ["X"]), "USRC17600001"),
    withIsrc(track(uri(2), "Canción", ["Band"], "Single"), "GBAYE0601498"),
    withIsrc(track(uri(3), "Canción", ["Band"], "Album"), "GBAYE0601498"),
  ] } }]]);
  const hit = await client.searchTrack({ name: "Song", artists: "Band", firstArtist: "Band", album: "Album", isrc: "gb-aye-06-01498" });
  assert.equal(hit.uri, uri(3));
  assert.equal(new URL(fetch.calls[0].url).searchParams.get("q"), "isrc:GBAYE0601498");
  assert.equal(fetch.calls.length, 1);
});

test("an ISRC that isn't found falls back to the name, and a malformed one isn't sent", async () => {
  const hit = { tracks: { items: [track(uri(1), "Song", ["Band"])] } }; // no external_ids: can't be confirmed
  const row = { name: "Song", artists: "Band", firstArtist: "Band", album: "" };
  const a = make([[200, hit], [200, hit]]);
  assert.equal((await a.client.searchTrack({ ...row, isrc: "GBAYE0601498" })).uri, uri(1));
  assert.equal(a.fetch.calls.length, 2);
  const b = make([[200, hit]]);
  await b.client.searchTrack({ ...row, isrc: "USX" });
  assert.match(new URL(b.fetch.calls[0].url).searchParams.get("q"), /^track:/);
});

test("the choices for a row are everything its searches offer, without searching twice", async () => {
  const { client, fetch } = make([
    [200, { tracks: { items: [track(uri(1), "Other", ["Band"], "One"), null] } }],
    [200, { tracks: { items: [{ ...track(uri(2), "Sing", ["Bond"], "Two"), explicit: true }] } }],
  ]);
  const row = { name: "Song", artists: "Band", firstArtist: "Band", album: "" };
  assert.equal(await client.searchTrack(row), null);
  assert.deepEqual(await client.trackChoices(row), [
    { uri: uri(1), name: "Other", artists: "Band", album: "One" },
    { uri: uri(2), name: "Sing", artists: "Bond", album: "Two", explicit: true },
  ]);
  assert.equal(fetch.calls.length, 2);
  assert.deepEqual(await client.trackChoices({ name: "", isrc: "" }), []);
});
