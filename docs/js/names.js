// Playlist names from Exportify file names, and matching them to the user's
// existing playlists.
//
// Exportify names each file after its playlist with whitespace runs turned
// into "_" and the characters / \ : * ? " < > | removed ("Road Trip" ->
// "Road_Trip.csv", "AC/DC Hits" -> "ACDC_Hits.csv"). Matching undoes that.

/** The file name without its .csv extension. */
export function playlistName(fileName) {
  return fileName.replace(/\.csv$/i, "");
}

/** Default name for a new playlist: the file name with underscores as spaces. */
export function defaultName(fileName) {
  return playlistName(fileName).replace(/_/g, " ");
}

/** Comparison key: underscores and spaces count as equal, and the characters
 *  Exportify drops from file names are ignored. Case still matters. */
export function nameKey(name) {
  return String(name)
    .replace(/[/\\:*?"<>|]/g, "")
    .replace(/[\s_]+/g, " ")
    .trim();
}

/** Which of the user's playlists a name should update:
 *  - {status: "none"}: create a new playlist
 *  - {status: "match", playlist}: one playlist matches, or exactly one of
 *    several has this exact name
 *  - {status: "ambiguous", candidates}: several match and none (or more than
 *    one) is exact, so the user has to choose */
export function matchPlaylist(playlists, name) {
  const key = nameKey(name);
  const candidates = playlists.filter((p) => p?.name !== undefined && nameKey(p.name) === key);
  if (!candidates.length) return { status: "none" };
  if (candidates.length === 1) return { status: "match", playlist: candidates[0] };
  const exact = candidates.filter((p) => p.name === name);
  if (exact.length === 1) return { status: "match", playlist: exact[0] };
  return { status: "ambiguous", candidates };
}
