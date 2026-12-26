// The few Spotify Web API calls this tool needs, with retry on rate limits.

import { fetchText } from "./auth.js";

export const API_BASE = "https://api.spotify.com/v1";
export const SEARCH_LIMIT = 10; // Spotify's maximum since the February 2026 changes

export class SpotifyError extends Error {}

/** 403: in Development Mode this almost always means the signed-in account
 *  isn't on the app's User Management allowlist. */
export class NotAllowlistedError extends SpotifyError {}

export function notAllowlistedMessage(detail) {
  return (
    `Spotify refused access (403${detail ? `: ${detail}` : ""}). The Spotify account you signed in with ` +
    `probably isn't on your app's allowlist. In the Spotify Developer Dashboard, open your app, go to ` +
    `User Management, and add that account's name and email (even if you own the app). ` +
    `The app's owner also needs Spotify Premium. Then sign out and sign in again.`
  );
}

/** Wait `s` seconds, or until `signal` aborts. */
const realSleep = (s, signal) =>
  new Promise((done) => {
    const timer = setTimeout(done, s * 1000);
    signal?.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });

/** Seconds to wait: the header is a number of seconds, or a date. */
function retryAfter(resp) {
  const header = resp.headers.get("retry-after") ?? "5";
  const v = header.trim() && Number.isFinite(Number(header)) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
  return Number.isFinite(v) ? Math.max(1, v) : 5;
}

export class SpotifyClient {
  constructor(
    auth,
    { fetch = globalThis.fetch.bind(globalThis), sleep = realSleep, maxRetries = 8, maxOfflineRetries = 3, maxRetryWait = 600, onWait = () => {}, signal } = {}
  ) {
    this.auth = auth;
    this._fetch = fetch;
    this._searched = new Map(); // search URL -> answer, for songs that are in several places
    this._sleep = sleep;
    this.maxRetries = maxRetries;
    this.maxRetryWait = maxRetryWait;
    this.maxOfflineRetries = maxOfflineRetries;
    this.onWait = onWait; // (seconds, "busy" when Spotify asked for the wait, else "failed")
    this.signal = signal; // stops between requests, and cuts a wait short
  }

  async request(method, path, { params, body } = {}) {
    let url = API_BASE + path;
    if (params) url += "?" + new URLSearchParams(params);
    if (this._searched.has(url)) return this._searched.get(url);
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    let refreshed = false;
    let attempts = 0;
    let offline = 0;
    const pause = async (wait, why) => {
      this.onWait(wait, why);
      await this._sleep(wait, this.signal);
    };
    for (;;) {
      this.signal?.throwIfAborted();
      const headers = { Authorization: `Bearer ${await this.auth.accessToken()}` };
      if (data !== undefined) headers["Content-Type"] = "application/json";
      let resp;
      try {
        resp = await fetchText(this._fetch, url, { method, headers, body: data }, { signal: this.signal });
      } catch (e) {
        // A write may have got through before the connection dropped, so only reads are repeated.
        if (!e.offline || method !== "GET" || ++offline > this.maxOfflineRetries) throw e;
        await pause(2 ** offline, "failed");
        continue;
      }

      if (resp.status === 401 && !refreshed) {
        await this.auth.refresh();
        refreshed = true;
        continue;
      }

      // 429 means the request was not applied, so any method is safe to retry.
      // 5xx is only retried for GET, so a POST is never applied twice.
      const retryable = resp.status === 429 || (resp.status >= 500 && method === "GET");
      if (retryable) {
        attempts++;
        if (attempts > this.maxRetries) {
          throw new SpotifyError(`${method} ${path}: gave up after ${this.maxRetries} retries (${resp.status})`);
        }
        const wait = resp.status === 429 ? retryAfter(resp) : Math.min(2 ** attempts, 30);
        if (wait > this.maxRetryWait) {
          throw new SpotifyError(
            `Spotify asked to wait ${wait}s before retrying (limit ${this.maxRetryWait}s). Try again later.`
          );
        }
        await pause(wait, resp.status === 429 ? "busy" : "failed");
        continue;
      }

      const { text } = resp;
      if (resp.status >= 400) {
        let msg = text.slice(0, 200);
        try {
          msg = JSON.parse(text).error?.message ?? msg;
        } catch {}
        if (resp.status === 403) throw new NotAllowlistedError(notAllowlistedMessage(msg));
        throw new SpotifyError(`${method} ${path} failed (${resp.status}): ${msg}`);
      }
      const answer = text ? JSON.parse(text) : null;
      if (path === "/search") this._searched.set(url, answer);
      return answer;
    }
  }

  createPlaylist(name, isPublic) {
    return this.request("POST", "/me/playlists", { body: { name, public: isPublic } });
  }

  async addItems(playlistId, uris) {
    if (uris.length > 100) throw new RangeError("Spotify accepts at most 100 items per request");
    await this.request("POST", `/playlists/${playlistId}/items`, { body: { uris } });
  }

  /** Replace every item in a playlist with these (at most 100) URIs. */
  async replaceItems(playlistId, uris) {
    if (uris.length > 100) throw new RangeError("Spotify accepts at most 100 items per request");
    await this.request("PUT", `/playlists/${playlistId}/items`, { body: { uris } });
  }

  /** Every playlist in the user's library that the user owns, in library order. */
  async ownedPlaylists() {
    const me = await this.request("GET", "/me");
    const owned = [];
    for (let offset = 0; ; ) {
      const page = await this.request("GET", "/me/playlists", { params: { limit: 50, offset } });
      const items = page?.items ?? [];
      owned.push(...items.filter((p) => p?.id && p.owner?.id === me.id));
      if (!page?.next || !items.length) return owned;
      offset += items.length;
    }
  }

  async _search(q) {
    const result = await this.request("GET", "/search", { params: { q, type: "track", limit: SEARCH_LIMIT } });
    return (result?.tracks?.items ?? []).filter((t) => t?.uri);
  }

  /** Best-effort match for a row without a Spotify link: by ISRC, the code that
   *  identifies a recording, when the row has one, then by name and artist.
   *  Returns {uri, name, artists, album} or null, with a `note` when the match
   *  is a different version. */
  async searchTrack(row) {
    const { name, artists, album } = row;
    const code = isrcOf(row);
    if (code) {
      const exact = (await this._search(`isrc:${code}`)).filter((t) => t.external_ids?.isrc?.toUpperCase() === code);
      // One recording can be on several releases: prefer the row's album.
      if (exact.length) return found(exact.find((t) => album && plain(t.album?.name) === plain(album)) ?? exact[0]);
    }
    let other = null; // the right song, but another version of it
    for (const q of nameQueries(row)) {
      const hit = pickTrack(await this._search(q), name, artists, album);
      if (hit && !hit.otherVersion) return found(hit);
      other ??= hit;
    }
    return other && { ...found(other), note: "a different version" };
  }

  /** Everything the same searches offer for a row, in Spotify's order, for the
   *  user to choose from: [{uri, name, artists, album}]. */
  async trackChoices(row) {
    const code = isrcOf(row);
    const out = [];
    for (const q of [...(code ? [`isrc:${code}`] : []), ...nameQueries(row)]) out.push(...(await this._search(q)).map(found));
    return out;
  }

  /** A playlist's items as {uri, addedAt (ms or null), local}, in order. */
  async playlistItems(playlistId) {
    const out = [];
    for (let offset = 0; ; ) {
      const page = await this.request("GET", `/playlists/${playlistId}/items`, { params: { limit: 50, offset } });
      const items = page?.items ?? [];
      for (const e of items) {
        // The 2026 API calls the track "item"; older responses call it "track".
        const uri = (e?.item ?? e?.track)?.uri ?? null;
        const addedAt = Date.parse(e?.added_at ?? "");
        out.push({ uri, addedAt: Number.isFinite(addedAt) ? addedAt : null, local: !!e?.is_local || !!uri?.startsWith("spotify:local:") });
      }
      if (!page?.next || !items.length) return out;
      offset += items.length;
    }
  }
}

/** A search result as the review shows it. */
function found({ uri, name, artists, album, explicit }) {
  const names = (artists ?? []).map((a) => a?.name).filter(Boolean);
  return { uri, name: name ?? "", artists: names.join(", "), album: album?.name ?? "", ...(explicit && { explicit }) };
}

/** The row's ISRC in Spotify's spelling, or "" when it has none that's valid. */
function isrcOf({ isrc }) {
  const code = String(isrc ?? "").replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code) ? code : "";
}

/** The searches for a row by name, strictest first. */
function nameQueries({ name, firstArtist }) {
  if (!name) return [];
  const clean = (s) => s.replace(/"/g, "");
  if (!firstArtist) return [`track:"${clean(name)}"`];
  return [`track:"${clean(name)}" artist:"${clean(firstArtist)}"`, `${name} ${firstArtist}`];
}

/** Lower case, without accents or punctuation, for comparing titles and names. */
function plain(text) {
  const s = String(text ?? "").toLowerCase();
  const words = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
  return words || s.trim(); // a title of symbols only, such as "???"
}

// Words that make a bracket or a " - " ending a note about the version, not part of the title.
const VERSION = /\b(?:live|remix|mix|acoustic|unplugged|instrumental|karaoke|demo|edit|version|remaster(?:ed)?|mono|stereo|reprise|sped up|slowed|session|cover|rework|bootleg|vip|extended|deluxe|bonus|explicit|clean|radio)\b/i;
const GUESTS = /^(?:(?:feat|ft|featuring|with)\b|from ["“'])/i; // guests, or the film it's from
// Versions that are the same recording as far as a playlist is concerned.
const SAME_RECORDING = /\b(?:\d{4}|\d+(?:st|nd|rd|th) anniversary|digital(?:ly)?|remaster(?:ed)?|mono|stereo|deluxe|bonus|track|original|album|single|explicit|clean|edition|version|mix)\b/g;

/** A title as {base, version}, both plain: "Song (feat. X) - Live in Rome" is
 *  {base: "song", version: "live in rome"}. `version` is "" for the ordinary
 *  recording, remasters included. */
export function splitTitle(title) {
  const versions = [];
  const isNote = (note) => {
    if (GUESTS.test(note.trim())) return true;
    if (!VERSION.test(note)) return false;
    versions.push(plain(note));
    return true;
  };
  let rest = String(title ?? "");
  rest = rest.replace(/[([]([^()[\]]*)[)\]]/g, (all, note, at) => (at > 0 && isNote(note) ? " " : all));
  rest = rest.replace(/\s(?:feat|ft)\.?\s.*$/i, (all) => (/ - /.test(all) ? all.slice(all.indexOf(" - ")) : ""));
  for (let at; (at = rest.lastIndexOf(" - ")) > 0 && isNote(rest.slice(at + 3)); ) rest = rest.slice(0, at);
  const all = versions.join(" ");
  // "Remix" and "Radio mix" are other recordings; "2011 Remaster" or "Original Mix" isn't.
  const other = all.replace(SAME_RECORDING, " ").replace(/\s+/g, " ").trim();
  return { base: plain(rest), version: other ? all : "" };
}

/** Every artist name a CSV field can mean, plain. Exportify separates artists
 *  with ";". Older exports used ",", which is also part of some names, so
 *  neighbouring pieces count joined up too. */
function artistNames(artists) {
  const sep = artists.includes(";") ? ";" : ",";
  const pieces = artists.split(sep).map((a) => a.trim()).filter(Boolean);
  const names = new Set();
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j <= (sep === ";" ? i + 1 : Math.min(pieces.length, i + 4)); j++) names.add(artistKey(pieces.slice(i, j).join(sep)));
  }
  return names;
}
const artistKey = (name) => plain(name).replace(/^the (?=.)/, "");

/** The best search result for a row, or null. The title has to be the same,
 *  apart from notes about the version, and an artist has to be the same (with
 *  no artist in the row, the whole title does). The same version comes first,
 *  then the same album. When only another version is found, it comes back as
 *  {...track, otherVersion: true} for the review to point out. */
export function pickTrack(candidates, name, artists, album) {
  const wanted = splitTitle(name);
  const names = artistNames(artists ?? "");
  const matches = [];
  for (const c of candidates) {
    if (!c?.uri) continue;
    const title = splitTitle(c.name);
    if (title.base !== wanted.base) continue;
    const sameVersion = title.version === wanted.version;
    if (names.size ? !(c.artists ?? []).some((a) => a?.name && names.has(artistKey(a.name))) : !sameVersion) continue;
    const sameAlbum = !!album && plain(c.album?.name) === plain(album);
    // Another live or acoustic take is closer than the studio recording.
    const kind = VERSION.exec(wanted.version)?.[0];
    const sameKind = !!kind && title.version.split(" ").includes(kind);
    matches.push({ c, sameVersion, score: (sameVersion ? 4 : sameKind ? 2 : 0) + (sameAlbum ? 1 : 0) });
  }
  if (!matches.length) return null;
  const best = matches.reduce((a, b) => (b.score > a.score ? b : a));
  return best.sameVersion ? best.c : { ...best.c, otherVersion: true };
}
