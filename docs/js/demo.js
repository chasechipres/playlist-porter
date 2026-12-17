// A pretend Spotify for the bundled example, so anyone can run the whole
// import (review, write, results) without an account. It has the same methods
// the importer and the page call on SpotifyClient, keeps everything in memory
// and never touches the network.

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A stable, made-up track URI for a name and artist: the same input always
 *  gives the same 22-character id. */
export function demoUri(name, artist = "") {
  let h = 2166136261;
  let id = "";
  const text = `${name}\u0000${artist}`;
  for (let round = 0; id.length < 22; round++) {
    for (const ch of text + round) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
    id += BASE62[h % 62];
  }
  return `spotify:track:${id}`;
}

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DemoSpotify {
  /** `delay` (ms) paces each call so the page's progress messages can be read. */
  constructor({ delay = 0, sleep = realSleep } = {}) {
    this.delay = delay;
    this._sleep = sleep;
    this.playlists = new Map(); // id -> {id, name, public, items: [{uri, addedAt}]}
    this.calls = [];
  }

  async _pause(call) {
    this.calls.push(call);
    if (this.delay) await this._sleep(this.delay);
  }

  /** The pretend library: the playlists made in this demo, as Spotify lists them. */
  async ownedPlaylists() {
    await this._pause("ownedPlaylists");
    return [...this.playlists.values()].map(({ id, name, items }) => ({ id, name, owner: { id: "demo" }, items: { total: items.length } }));
  }

  /** No external_urls: the page shows the name without a link to Spotify. */
  async createPlaylist(name, isPublic) {
    await this._pause("createPlaylist");
    const id = `demo${this.playlists.size + 1}`;
    this.playlists.set(id, { id, name, public: !!isPublic, items: [] });
    return { id, name };
  }

  async addItems(id, uris) {
    if (uris.length > 100) throw new RangeError("Spotify accepts at most 100 items per request");
    await this._pause("addItems");
    const now = Date.now();
    this.playlists.get(id).items.push(...uris.map((uri) => ({ uri, addedAt: now })));
  }

  async replaceItems(id, uris) {
    if (uris.length > 100) throw new RangeError("Spotify accepts at most 100 items per request");
    await this._pause("replaceItems");
    const now = Date.now();
    this.playlists.get(id).items = uris.map((uri) => ({ uri, addedAt: now }));
  }

  async playlistItems(id) {
    await this._pause("playlistItems");
    return this.playlists.get(id).items.map(({ uri, addedAt }) => ({ uri, addedAt, local: false }));
  }

  /** Every track "matches" itself, so the review shows how name matching reads. */
  async searchTrack({ name, firstArtist }) {
    await this._pause("searchTrack");
    if (!name) return null;
    return { uri: demoUri(name, firstArtist ?? ""), name, artists: firstArtist ?? "" };
  }
}
