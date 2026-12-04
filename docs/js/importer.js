// Turn CSV rows into Spotify playlists.

import { firstArtist, readRows } from "./csv.js";
import { flowOrder } from "./flow.js";
import { defaultName, matchPlaylist } from "./names.js";

export const BATCH_SIZE = 100; // max items per add request
export const PLAYLIST_CAP = 10_000; // Spotify's max items per playlist

const URI_RE = /^spotify:(track|episode):[A-Za-z0-9]{22}$/;

/** URIs in CSV order, plus every row that could not be imported. */
export async function resolve(rows, client, source, onProgress = () => {}) {
  const uris = [];
  const skipped = [];
  const skip = (r, reason) =>
    skipped.push({ file: source, row: r.row, trackName: r.name, artists: r.artists, uri: r.uri, reason });

  for (const [i, r] of rows.entries()) {
    if (r.uri.startsWith("spotify:local:")) {
      skip(r, "local file (not on Spotify)");
    } else if (r.uri) {
      if (URI_RE.test(r.uri)) uris.push(r.uri);
      else skip(r, "unrecognised URI");
    } else if (!r.name) {
      skip(r, "no URI and no track name");
    } else {
      const found = await client.searchTrack({ ...r, firstArtist: firstArtist(r.artists) });
      if (found) uris.push(found);
      else skip(r, "no search match");
    }
    onProgress(i + 1, rows.length);
  }
  return { uris, skipped };
}

export function splitParts(name, uris, cap = PLAYLIST_CAP) {
  const chunks = [];
  for (let i = 0; i < uris.length; i += cap) chunks.push(uris.slice(i, i + cap));
  if (chunks.length <= 1) return [[name, uris]];
  return chunks.map((c, i) => [`${name} (Part ${i + 1} of ${chunks.length})`, c]);
}

/** Import one CSV's text as one playlist (or several parts).
 *
 *  - `name`: the name for a new playlist (default: the file name, underscores
 *    as spaces). It's also what's matched against `owned`.
 *  - `owned`: the user's own playlists. A part matching one (see matchPlaylist)
 *    has its tracks replaced, keeping its real name; otherwise a new playlist is
 *    created and added to `owned`. A part that matches several is skipped.
 *  - `choice`: the user's decision for a single-part import, overriding the
 *    automatic match: {playlist} to update that one, or "new" to create.
 *  - `flowStart`: a spreadsheet row number (or null for the first usable row)
 *    turns on flow order; leave it undefined to keep CSV order. */
export async function importCsv(
  fileName,
  text,
  client,
  { isPublic = false, log = () => {}, name = defaultName(fileName), owned = [], choice, flowStart } = {}
) {
  let rows = readRows(text, fileName);
  if (flowStart !== undefined) {
    const flow = flowOrder(rows, flowStart);
    rows = flow.rows;
    if (!flow.ordered) log(`${fileName}: no Tempo/Key/Mode data; kept CSV order.`);
    else if (flow.missing) log(`${fileName}: flow order applied; ${flow.missing} row(s) without tempo or key put at the end.`);
  }
  const { uris, skipped } = await resolve(rows, client, fileName);
  const created = [];
  const updated = [];
  const ambiguous = [];
  if (!uris.length) {
    log(`${fileName}: no importable tracks; no playlist created or changed.`);
    return { created, updated, ambiguous, skipped };
  }
  const parts = splitParts(name.trim(), uris);
  for (const [partName, part] of parts) {
    const match = parts.length === 1 && choice ? (choice === "new" ? { status: "none" } : { status: "match", ...choice }) : matchPlaylist(owned, partName);
    if (match.status === "ambiguous") {
      const names = match.candidates.map((p) => `'${p.name}'`).join(", ");
      ambiguous.push({ name: partName, candidates: match.candidates });
      log(`${fileName}: skipped '${partName}': several of your playlists match (${names}). Choose one, or rename one in Spotify, then import again.`);
      continue;
    }
    let playlist = match.playlist;
    const replacing = match.status === "match";
    let start = 0;
    if (replacing) {
      // PUT replaces everything with the first batch; the rest are appended.
      await client.replaceItems(playlist.id, part.slice(0, BATCH_SIZE));
      start = BATCH_SIZE;
    } else {
      playlist = { ...(await client.createPlaylist(partName, isPublic)), name: partName };
      owned.push(playlist);
    }
    for (let i = start; i < part.length; i += BATCH_SIZE) {
      await client.addItems(playlist.id, part.slice(i, i + BATCH_SIZE));
    }
    const url = playlist.external_urls?.spotify ?? "";
    // An updated playlist keeps its real Spotify name.
    const entry = { name: playlist.name, id: playlist.id, url, count: part.length };
    const tracks = `${part.length} track${part.length === 1 ? "" : "s"}`;
    if (replacing) {
      updated.push(entry);
      log(`Updated '${playlist.name}': now ${tracks}`, url);
    } else {
      created.push(entry);
      log(`Created '${playlist.name}' with ${tracks}`, url);
    }
  }
  return { created, updated, ambiguous, skipped };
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
