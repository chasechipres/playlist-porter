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

/** URIs in row order, every row that could not be imported, and the rows that
 *  had no URI and were looked up by name: {row, match} where match is the
 *  search result ({uri, name, artists}) or null. */
export async function resolve(rows, client, source, onProgress = () => {}) {
  const uris = [];
  const skipped = [];
  const searched = [];
  const skip = (r, reason) =>
    skipped.push({ file: source, row: r.row, trackName: r.name, artists: r.artists, uri: r.uri, reason });

  for (const [i, r] of rows.entries()) {
    if (r.uri.startsWith("spotify:local:")) {
      skip(r, "local file (not on Spotify)");
    } else if (r.uri) {
      const uri = spotifyUri(r.uri);
      if (uri) uris.push(uri);
      else skip(r, "unrecognised URI");
    } else if (!r.name) {
      skip(r, "no URI and no track name");
    } else {
      const found = await client.searchTrack({ ...r, firstArtist: firstArtist(r.artists) });
      searched.push({ row: r, match: found });
      if (found) uris.push(found.uri);
      else skip(r, "no search match");
    }
    onProgress(i + 1, rows.length);
  }
  return { uris, skipped, searched };
}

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
 *
 *  Each part is {name, action: "create" | "update" | "ambiguous", uris, ...};
 *  updates also carry the playlist and mergeWithExisting's counts. */
export async function planCsv(
  fileName,
  text,
  client,
  { name = defaultName(fileName), owned = [], choice, flowStart, mode = "keep", fileTime, onProgress } = {}
) {
  let rows = readRows(text, fileName);
  let flow = null;
  if (flowStart !== undefined) {
    flow = flowOrder(rows, flowStart);
    rows = flow.rows;
  }
  const { uris, skipped, searched } = await resolve(rows, client, fileName, onProgress);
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
      const current = await client.playlistItems(match.playlist.id);
      const merged = mergeWithExisting(partUris, current, { mode, fileTime });
      parts.push({ name: match.playlist.name, action: "update", playlist: match.playlist, before: current.length, ...merged });
    }
  }
  return { fileName, flow, searched, skipped, parts };
}

/** Write a plan to Spotify. New playlists are added to `owned`; a second plan
 *  in the same run that would create the same name updates that one instead. */
export async function applyPlan(plan, client, { isPublic = false, owned = [], log = () => {} } = {}) {
  const created = [];
  const updated = [];
  const ambiguous = [];
  if (!plan.parts.length) log(`${plan.fileName}: no importable tracks; no playlist created or changed.`);
  for (const part of plan.parts) {
    if (part.action === "ambiguous") {
      const names = part.candidates.map((p) => `'${p.name}'`).join(", ");
      ambiguous.push({ name: part.name, candidates: part.candidates });
      log(`${plan.fileName}: skipped '${part.name}': several of your playlists match (${names}). Choose one, or rename one in Spotify, then import again.`);
      continue;
    }
    let playlist = part.playlist;
    if (part.action === "create") playlist = owned.find((p) => p.createdHere && p.name === part.name);
    const replacing = !!playlist;
    if (!playlist) {
      playlist = { ...(await client.createPlaylist(part.name, isPublic)), name: part.name, createdHere: true };
      owned.push(playlist);
    }
    let start = 0;
    if (replacing) {
      // PUT replaces everything with the first batch; the rest are appended.
      await client.replaceItems(playlist.id, part.uris.slice(0, BATCH_SIZE));
      start = BATCH_SIZE;
    }
    for (let i = start; i < part.uris.length; i += BATCH_SIZE) {
      await client.addItems(playlist.id, part.uris.slice(i, i + BATCH_SIZE));
    }
    const url = playlist.external_urls?.spotify ?? "";
    const count = part.uris.length;
    // An updated playlist keeps its real Spotify name.
    const entry = { name: playlist.name, id: playlist.id, url, count, kept: part.kept?.length ?? 0, removed: part.removed ?? 0 };
    const tracks = `${count} track${count === 1 ? "" : "s"}`;
    if (replacing) {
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
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportCsv(skipped) {
  const lines = [REPORT_FIELDS.join(",")];
  for (const s of skipped) {
    lines.push([s.file, s.row, s.trackName, s.artists, s.uri, s.reason].map(csvField).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
