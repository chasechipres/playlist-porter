// Turning what the user picks or drops (CSVs, Exportify's zip, a folder) into
// playlist CSVs, plus the summary and audio-features warning shown after.

import { camelot } from "./flow.js";
import { unzip } from "./zip.js";

const isCsv = (name) => /\.csv$/i.test(name);
const isZip = (name) => /\.zip$/i.test(name);
const baseName = (path) => path.split("/").pop();
// Skip macOS resource forks and hidden files that zip tools add.
const isJunk = (path) => path.startsWith("__MACOSX/") || baseName(path).startsWith(".");

/** The same file as UTF-8. Excel's "Unicode text" is UTF-16, which starts with a
 *  mark saying so; other bytes that aren't valid UTF-8 are read as Windows-1252,
 *  what Excel's plain "CSV" uses in most Western languages. */
async function asUtf8(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let encoding = null;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      encoding = "windows-1252";
    }
  }
  if (!encoding) return file;
  return new File([new TextDecoder(encoding).decode(bytes)], file.name, { type: "text/csv", lastModified: file.lastModified });
}

/** CSV Files, as UTF-8, from a selection: CSVs as-is, and every CSV inside a zip. From a
 *  folder, only files directly inside it. Returns {csvs, errors}, sorted by name. */
export async function collectCsvs(list) {
  const csvs = [];
  const errors = [];
  // For a folder, webkitRelativePath is "Folder/file.csv"; deeper paths are subfolders.
  const topLevel = (f) => !f.webkitRelativePath || f.webkitRelativePath.split("/").length === 2;
  for (const f of list) {
    if (!topLevel(f)) continue;
    if (isCsv(f.name)) {
      csvs.push(f);
    } else if (isZip(f.name)) {
      try {
        const entries = await unzip(new Uint8Array(await f.arrayBuffer()));
        const inside = entries.filter((e) => isCsv(e.name) && !isJunk(e.name));
        if (!inside.length) errors.push({ name: f.name, message: "no CSV files inside this zip" });
        // Entries take the zip's date: it's when the export was downloaded,
        // which "keep songs added since the export" compares against.
        for (const e of inside) {
          csvs.push(new File([e.data], baseName(e.name), { type: "text/csv", lastModified: f.lastModified }));
        }
      } catch (e) {
        errors.push({ name: f.name, message: e.message });
      }
    }
  }
  csvs.sort((a, b) => a.name.localeCompare(b.name));
  return { csvs: await Promise.all(csvs.map(asUtf8)), errors };
}

const hasTempoKey = (r) => !!camelot(r.key, r.mode) && r.tempo > 0;
const hasEnergy = (r) => r.energy !== null && r.energy >= 0 && r.energy <= 1;

/** Counts over loaded playlists (arrays of rows from readRows). */
export function summarize(playlists) {
  const rows = playlists.flat();
  return {
    playlists: playlists.length,
    tracks: rows.length,
    withTempoKey: rows.filter(hasTempoKey).length,
    withEnergy: rows.filter((r) => hasTempoKey(r) && hasEnergy(r)).length,
  };
}

const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** "11 playlists, 1,240 tracks, 96% with BPM and key". The percentage rounds
 *  down, so it only says 100% when every track has both. */
export function summaryText(s) {
  const parts = [plural(s.playlists, "playlist"), plural(s.tracks, "track")];
  if (s.tracks) parts.push(`${Math.floor((100 * s.withTempoKey) / s.tracks)}% with BPM and key`);
  return parts.join(", ");
}

/** A plain warning when Flow order is on but the audio-feature columns are
 *  missing or blank, or "" when there's nothing to warn about. */
export function audioFeaturesWarning(s, flowOn) {
  if (!flowOn || !s.tracks) return "";
  if (!s.withTempoKey) {
    return (
      "These files have no Tempo, Key or Mode values, so Flow order will keep CSV order. Exportify adds them " +
      "automatically (there's no setting to turn on): they're missing if the CSV came from another tool, and blank " +
      "if Spotify didn't return audio features for that export. Export again from exportify.net and load the new " +
      "files. If they're still blank, untick Flow order."
    );
  }
  if (!s.withEnergy) {
    return (
      "These files have BPM and key but no Energy values, so Flow order will build the set by tempo instead of " +
      "energy. Export again from exportify.net to get the Energy column."
    );
  }
  const without = s.tracks - s.withTempoKey;
  if (without) return `${plural(without, "track")} without BPM or key will go at the end of their playlists.`;
  return "";
}
