// "Flow order": reorder a playlist like a DJ set, using only the Tempo, Key and
// Mode columns Exportify writes. Each next track is harmonically compatible
// (Camelot wheel) and close in tempo, with a gentle build then cool-down.

export const TEMPO_TOLERANCE = 0.06; // next track within about 6% BPM
export const BUILD_SHARE = 0.7; // first 70% of the set builds, the rest cools down
export const TEMPO_STEP = 0.01; // aim about 1% faster (or slower) each track
export const KEY_STEP_COST = 0.01; // one step around the wheel costs like 1% BPM

/** Camelot code ("8A", "9B", …) for a Spotify pitch class (0 = C … 11 = B) and
 *  mode (1 = major, 0 = minor), or null if either is missing or out of range. */
export function camelot(key, mode) {
  if (!Number.isInteger(key) || key < 0 || key > 11 || (mode !== 0 && mode !== 1)) return null;
  // A minor key shares its number with its relative major, 3 semitones up.
  const major = mode === 1 ? key : (key + 3) % 12;
  // Each step of the wheel is a fifth (7 semitones); C major is 8B.
  return `${((major * 7 + 7) % 12) + 1}${mode === 1 ? "B" : "A"}`;
}

const parse = (code) => ({ n: parseInt(code, 10), letter: code.at(-1) });

/** Steps apart on the wheel: around the circle, plus one for switching A/B. */
export function keyDistance(a, b) {
  const x = parse(a);
  const y = parse(b);
  const d = Math.abs(x.n - y.n);
  return Math.min(d, 12 - d) + (x.letter === y.letter ? 0 : 1);
}

/** Same code, one number either way with the same letter, or the A/B pair. */
export function keysCompatible(a, b) {
  const x = parse(a);
  const y = parse(b);
  return x.n === y.n || (x.letter === y.letter && keyDistance(a, b) === 1);
}

/** Tempo `b` as heard against `a`: halved or doubled when that is closer. */
export function matchedTempo(a, b) {
  return [b, b * 2, b / 2].reduce((best, t) => (Math.abs(t - a) < Math.abs(best - a) ? t : best));
}

export function tempoCompatible(a, b, tolerance = TEMPO_TOLERANCE) {
  return Math.abs(matchedTempo(a, b) / a - 1) <= tolerance;
}

/** Rows reordered for flow, starting from the row whose spreadsheet row number is
 *  `startRow` (or the first usable row). Rows without a tempo or key keep their
 *  order at the end. Returns {rows, ordered, missing}. */
export function flowOrder(rows, startRow) {
  const tracks = [];
  const missing = [];
  for (const r of rows) {
    const code = camelot(r.key, r.mode);
    if (code && r.tempo > 0) tracks.push({ r, code, tempo: r.tempo });
    else missing.push(r);
  }
  if (!tracks.length) return { rows: [...rows], ordered: 0, missing: missing.length };

  const remaining = new Set(tracks);
  let current = tracks.find((t) => t.r.row === startRow) ?? tracks[0];
  const order = [];
  const buildSteps = Math.ceil(tracks.length * BUILD_SHARE);
  for (;;) {
    order.push(current);
    remaining.delete(current);
    if (!remaining.size) break;
    const direction = order.length < buildSteps ? 1 : -1;
    const target = current.tempo * (1 + direction * TEMPO_STEP);
    const cost = (t) =>
      Math.abs(matchedTempo(target, t.tempo) - target) / current.tempo + KEY_STEP_COST * keyDistance(current.code, t.code);
    const all = [...remaining];
    const compatible = all.filter((t) => keysCompatible(current.code, t.code) && tempoCompatible(current.tempo, t.tempo));
    // With no compatible track left, take the nearest one anyway so none is dropped.
    const pool = compatible.length ? compatible : all;
    current = pool.reduce((best, t) => (cost(t) < cost(best) ? t : best));
  }
  return { rows: [...order.map((t) => t.r), ...missing], ordered: order.length, missing: missing.length };
}
