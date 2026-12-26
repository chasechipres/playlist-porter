// Turn CSV rows into Spotify playlists, in two steps so nothing changes in
// Spotify until the user has reviewed it:
//   planCsv   reads only: searches, matches existing playlists, works out what
//             each playlist will contain
//   applyPlan writes the plan to Spotify

import { firstArtist, readRows } from "./csv.js";
import { flowOrder } from "./flow.js";
import { defaultName, matchPlaylist } from "./names.js";

export const BATCH_SIZE = 100; // max items per add request
export const PLAYLIST_CAP = 10_000; // Spotify's max items per playlist

const URI_RE = /^spotify:(track|episode):([A-Za-z0-9]{22})(?:[?#].*)?$/;
// What "Copy link" gives, with or without the language part some visitors get.
const LINK_RE = /^(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|episode)\/([A-Za-z0-9]{22})\/?(?:[?#].*)?$/;

/** The plain URI of a track or episode from its URI or link, or null. */
export function spotifyUri(text) {
  const [, kind, id] = URI_RE.exec(text) ?? LINK_RE.exec(text) ?? [];
  return id ? `spotify:${kind}:${id}` : null;
}

/** What each row is, in row order: {row, uri} to import, {row, reason} when it
 *  can't be, or {row, match} when it had no URI and was looked up by name.
 *  `match` is the search result ({uri, name, artists, album, note?}) or null. */
async function resolve(rows, client, onProgress = () => {}) {
  const items = [];
  for (const [i, row] of rows.entries()) {
    if (row.uri.startsWith("spotify:local:")) {
      items.push({ row, reason: "local file (not on Spotify)" });
    } else if (row.uri) {
      const uri = spotifyUri(row.uri);
      items.push(uri ? { row, uri } : { row, reason: "unrecognised URI" });
    } else if (!row.name && !row.isrc) {
      items.push({ row, reason: "no URI and no track name" });
    } else {
      items.push({ row, match: await client.searchTrack({ ...row, firstArtist: firstArtist(row.artists) }) });
    }
    onProgress(i + 1, rows.length);
  }
  return items;
}

/** The track a looked-up row will import: the user's pick, else the match. Null
 *  when there's neither, or the user left it out. */
export const chosenTrack = ({ row, match }, picks) => (picks.has(row.row) ? picks.get(row.row) : match);

export function splitParts(name, uris, cap = PLAYLIST_CAP) {
  const chunks = [];
  for (let i = 0; i < uris.length; i += cap) chunks.push(uris.slice(i, i + cap));
  if (chunks.length <= 1) return [[name, uris]];
  return chunks.map((c, i) => [`${name} (Part ${i + 1} of ${chunks.length})`, c]);
}

/** What an existing playlist will contain: the CSV's tracks in CSV order, then
 *  (in "keep" mode) the songs added in Spotify after the file was saved.
 *
 *  `current` is the playlist's items as {uri, addedAt (ms or null), local}.
 *  A song not in the CSV is kept when it was added after `fileTime`, or when
 *  either date is unknown (the safe choice). Local files can't be added back
 *  through the API, so they're always removed. Returns {uris, kept, removed,
 *  removedLocal, added}: `added` counts CSV tracks not already in the playlist. */
export function mergeWithExisting(csvUris, current, { mode = "keep", fileTime } = {}) {
  const inCsv = new Set(csvUris);
  const room = PLAYLIST_CAP - csvUris.length;
  const kept = [];
  const seen = new Set();
  let removed = 0;
  let removedLocal = 0;
  for (const it of current) {
    if (it.uri && inCsv.has(it.uri)) continue;
    const newer = !fileTime || it.addedAt == null || it.addedAt > fileTime;
    const keep = mode === "keep" && it.uri && !it.local && newer && !seen.has(it.uri) && kept.length < room;
    if (keep) {
      kept.push(it.uri);
      seen.add(it.uri);
    } else {
      removed++;
      if (it.local) removedLocal++;
    }
  }
  const before = new Set(current.map((it) => it.uri));
  const added = csvUris.filter((u) => !before.has(u)).length;
  return { uris: [...csvUris, ...kept], kept, removed, removedLocal, added };
}

/** Work out, without changing anything, what importing one CSV will do.
 *
 *  - `name`: the name for a new playlist (default: the file name, underscores
 *    as spaces). It's also what's matched against `owned`.
 *  - `owned`: the user's own playlists (see matchPlaylist).
 *  - `choice`: the user's decision for a single-part import, overriding the
 *    automatic match: {playlist} to update that one, or "new" to create.
 *  - `flowStart`: a spreadsheet row number (or null for the first usable row)
 *    turns on flow order; leave it undefined to keep CSV order.
 *  - `mode`: "keep" (default) keeps songs added in Spotify after `fileTime`
 *    (the CSV file's date, in ms); "replace" makes the playlist match the CSV.
 *  - `picks`: a Map of the user's choices for rows looked up by name, from the
 *    spreadsheet row number to a track, or null to leave the row out.
 *
 *  Each part is {name, action: "create" | "update" | "ambiguous", uris, ...};
 *  updates also carry the playlist and mergeWithExisting's counts. */
export async function planCsv(
  fileName,
  text,
  client,
  { name = defaultName(fileName), owned = [], choice, flowStart, mode = "keep", fileTime, picks = new Map(), onProgress } = {}
) {
  let rows = readRows(text, fileName);
  let flow = null;
  if (flowStart !== undefined) {
    flow = flowOrder(rows, flowStart);
    rows = flow.rows;
  }
  const items = await resolve(rows, client, onProgress);
  const searched = items.filter((it) => it.match !== undefined);
  return planParts({ fileName, flow, items, searched, name, owned, choice, mode, fileTime, picks, current: new Map() }, client);
}

/** The plan with its playlists worked out from its rows and picks. Call it again
 *  after changing `plan.picks`: nothing is searched, and a playlist that was
 *  already read (kept in `plan.current`) isn't read again. */
export async function planParts(plan, client) {
  const { fileName, items, name, owned, choice, mode, fileTime, picks, current } = plan;
  const uris = [];
  const skipped = [];
  for (const it of items) {
    const uri = it.match === undefined ? it.uri : chosenTrack(it, picks)?.uri;
    if (uri) {
      uris.push(uri);
      continue;
    }
    const { row, name: trackName, artists, uri: given } = it.row;
    const reason = it.reason ?? (it.match ? "left out in the review" : "no search match");
    skipped.push({ file: fileName, row, trackName, artists, uri: given, reason });
  }
  const parts = [];
  const split = uris.length ? splitParts(name.trim(), uris) : [];
  for (const [partName, partUris] of split) {
    const match =
      split.length === 1 && choice
        ? choice === "new"
          ? { status: "none" }
          : { status: "match", playlist: choice.playlist }
        : matchPlaylist(owned, partName);
    if (match.status === "ambiguous") {
      parts.push({ name: partName, action: "ambiguous", candidates: match.candidates, uris: partUris });
    } else if (match.status === "none") {
      parts.push({ name: partName, action: "create", uris: partUris, added: partUris.length });
    } else {
      const { id } = match.playlist;
      if (!current.has(id)) current.set(id, await client.playlistItems(id));
      const before = current.get(id);
      const merged = mergeWithExisting(partUris, before, { mode, fileTime });
      parts.push({ name: match.playlist.name, action: "update", playlist: match.playlist, before: before.length, ...merged });
    }
  }
  // Tracks the CSV lists more than once. They're all imported, as the CSV says.
  const repeats = uris.length - new Set(uris).size;
  return { ...plan, skipped, parts, repeats };
}

/** Which files would write to the same playlist, or create two with one name.
 *  Each write sets a playlist's whole contents, so the later file would replace
 *  the earlier one's tracks. `targets` is a list per file of what it writes:
 *  {playlist} to update that one, {name} to create it. Returns, for each file,
 *  the indexes of the others it clashes with. */
export function sharedTargets(targets) {
  const users = new Map(); // playlist -> indexes of the files that write to it
  const keys = targets.map((list) => new Set(list.map((t) => (t.playlist ? `id ${t.playlist.id}` : `new ${t.name.trim()}`))));
  keys.forEach((set, i) => set.forEach((key) => users.set(key, [...(users.get(key) ?? []), i])));
  return keys.map((set, i) => [...new Set([...set].flatMap((key) => users.get(key)))].filter((j) => j !== i));
}

/** The same check on finished plans, which also know a split playlist's parts. */
export const clashingPlans = (plans) => sharedTargets(plans.map((plan) => plan.parts.filter((p) => p.action !== "ambiguous")));

/** Write a plan to Spotify. New playlists are added to `owned`.
 *
 *  If Spotify stops it part-way, the error carries what it had done, as
 *  `result` (the same shape as the return value, plus `partial`: the playlist
 *  it stopped in, with how many tracks are known to be there), and `rest`: a
 *  plan for what's left. That one sets the unfinished playlist's contents from
 *  the start, so it's right whether or not the last request got through. */
export async function applyPlan(plan, client, { isPublic = false, owned = [], log = () => {} } = {}) {
  const created = [];
  const updated = [];
  const ambiguous = [];
  let written = 0; // tracks known to be in the playlist being written
  if (!plan.parts.length) log(`${plan.fileName}: no importable tracks; no playlist created or changed.`);
  for (const [n, part] of plan.parts.entries()) {
    if (part.action === "ambiguous") {
      const names = part.candidates.map((p) => `'${p.name}'`).join(", ");
      ambiguous.push({ name: part.name, candidates: part.candidates });
      log(`${plan.fileName}: skipped '${part.name}': several of your playlists match (${names}). Choose one, or rename one in Spotify, then import again.`);
      continue;
    }
    let playlist = part.playlist;
    const replacing = !!playlist;
    written = 0;
    try {
      if (!playlist) {
        playlist = { ...(await client.createPlaylist(part.name, isPublic)), name: part.name };
        owned.push(playlist);
      }
      while (written < part.uris.length) {
        const batch = part.uris.slice(written, written + BATCH_SIZE);
        // PUT replaces everything with the first batch; the rest are appended.
        if (replacing && !written) await client.replaceItems(playlist.id, batch);
        else await client.addItems(playlist.id, batch);
        written += batch.length;
      }
    } catch (e) {
      const url = playlist?.external_urls?.spotify ?? "";
      const partial = playlist ? { name: playlist.name, id: playlist.id, url, written, count: part.uris.length } : null;
      e.result = { created, updated, ambiguous, skipped: plan.skipped, partial };
      // A playlist created just now is still a new one to the user.
      const unfinished = playlist ? { ...part, action: "update", playlist, isNew: part.isNew || !replacing } : part;
      e.rest = { ...plan, skipped: [], parts: [unfinished, ...plan.parts.slice(n + 1)] };
      throw e;
    }
    const url = playlist.external_urls?.spotify ?? "";
    const count = part.uris.length;
    // An updated playlist keeps its real Spotify name.
    const entry = { name: playlist.name, id: playlist.id, url, count, kept: part.kept?.length ?? 0, removed: part.removed ?? 0 };
    const tracks = `${count} track${count === 1 ? "" : "s"}`;
    if (replacing && !part.isNew) {
      updated.push(entry);
      log(`Updated '${playlist.name}': now ${tracks}`, url);
    } else {
      created.push(entry);
      log(`Created '${playlist.name}' with ${tracks}`, url);
    }
  }
  return { created, updated, ambiguous, skipped: plan.skipped };
}

/** Plan and apply in one go (no review step), with the same options as both. */
export async function importCsv(fileName, text, client, options = {}) {
  const { log = () => {} } = options;
  const plan = await planCsv(fileName, text, client, options);
  if (plan.flow && !plan.flow.ordered) log(`${fileName}: no Tempo/Key/Mode data; kept CSV order.`);
  else if (plan.flow?.missing) log(`${fileName}: flow order applied; ${plan.flow.missing} row(s) without tempo or key put at the end.`);
  return applyPlan(plan, client, options);
}

export const REPORT_FIELDS = ["file", "row", "track_name", "artists", "uri", "reason"];

function csvField(v) {
  let s = String(v ?? "");
  // A spreadsheet would run a cell that starts like this as a formula.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportCsv(skipped) {
  const lines = [REPORT_FIELDS.join(",")];
  for (const s of skipped) {
    lines.push([s.file, s.row, s.trackName, s.artists, s.uri, s.reason].map(csvField).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
