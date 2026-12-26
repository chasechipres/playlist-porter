// Shared fakes. Tests never call Spotify.

/** A syntactically valid, fake Spotify URI (22-char base62 id). */
export const uri = (n, kind = "track") => `spotify:${kind}:${String(n).padStart(22, "0")}`;

/** Build a CSV string from a header and rows, quoting as needed. */
export function csv(rows, header = ["Track URI", "Track Name", "Artist Name(s)", "Album Name", "Release Date"]) {
  const q = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [header, ...rows].map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
}

/** fetch() stand-in that records calls and replays [status, json, headers] tuples. */
export function fakeFetch(responses = []) {
  const queue = [...responses];
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, ...init });
    const [status, payload, headers = {}] = queue.shift();
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      status,
      headers: { get: (k) => lower[k.toLowerCase()] ?? null },
      text: async () => (payload === undefined || payload === null ? "" : JSON.stringify(payload)),
    };
  };
  fn.calls = calls;
  return fn;
}

export class FakeAuth {
  constructor() {
    this.refreshes = 0;
    this.token = "t0";
  }
  async accessToken() {
    return this.token;
  }
  async refresh() {
    this.refreshes++;
    this.token = `t${this.refreshes}`;
  }
}

/** In-memory stand-in for SpotifyClient used by importer tests. */
export class FakeClient {
  constructor(searchResults = {}) {
    this.searchResults = searchResults;
    this.playlists = {};
    this.addCalls = [];
    this.searches = [];
  }
  async createPlaylist(name, isPublic) {
    const id = `pl${Object.keys(this.playlists).length}`;
    this.playlists[id] = { name, public: isPublic, items: [] };
    return { id, external_urls: { spotify: `https://open.spotify.com/playlist/${id}` } };
  }
  async addItems(id, uris) {
    if (uris.length > 100) throw new Error("batch too big");
    this.addCalls.push(uris.length);
    this.playlists[id].items.push(...uris);
  }
  async replaceItems(id, uris) {
    if (uris.length > 100) throw new Error("batch too big");
    this.addCalls.push(`replace ${uris.length}`);
    this.playlists[id].items = [...uris];
  }
  /** searchResults map a track name to a URI, or to {uri, name, artists}. */
  async searchTrack({ name, firstArtist }) {
    this.searches.push([name, firstArtist]);
    const hit = this.searchResults[name];
    if (!hit) return null;
    return typeof hit === "string" ? { uri: hit, name, artists: firstArtist ?? "" } : hit;
  }
  /** `choices` maps a track name to what the picker is offered. */
  async trackChoices({ name }) {
    return this.choices?.[name] ?? [];
  }
  /** Items with dates from `this.addedAt` (uri -> ms); unknown dates are null. */
  async playlistItems(id) {
    this.itemReads = (this.itemReads ?? 0) + 1;
    return this.playlists[id].items.map((uri) => ({
      uri,
      addedAt: this.addedAt?.[uri] ?? null,
      local: uri.startsWith("spotify:local:"),
    }));
  }
}

export function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

/** Build a zip in memory: entries are [name, text, "store" | "deflate"]. CRCs are
 *  real, so other zip tools accept it too. */
export async function makeZip(entries) {
  const enc = new TextEncoder();
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const deflate = async (b) =>
    new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text, how = "store"] of entries) {
    const nameBytes = enc.encode(name);
    const raw = enc.encode(text);
    const data = how === "deflate" ? await deflate(raw) : raw;
    const method = how === "deflate" ? 8 : 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, method, true);
    local.setUint32(14, crc32(raw), true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, nameBytes.length, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, method, true);
    cd.setUint32(16, crc32(raw), true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, raw.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Uint8Array(await new Blob([...parts, ...central, new Uint8Array(end.buffer)]).arrayBuffer());
}
