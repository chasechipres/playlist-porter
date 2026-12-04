// "Flow order": reorder a playlist like a DJ set from the Key, Mode, Tempo and
// Energy columns Exportify writes. Each column has one job:
// - Key + Mode: each next track is harmonically compatible (Camelot wheel).
// - Tempo: each step stays within about 6% BPM, so transitions blend.
// - Energy: shapes the set, rising for the first 70% then easing off. Tracks
//   with no Energy fall back to a tempo-based build.

export const TEMPO_TOLERANCE = 0.06; // next track within about 6% BPM
export const BUILD_SHARE = 0.7; // first 70% of the set builds, the rest cools down
export const TEMPO_STEP = 0.01; // fallback build: aim about 1% faster (or slower) each track
export const KEY_STEP_COST = 0.01; // one step around the wheel costs like 1% BPM (or 0.01 energy)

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

/** Target energy for each of `n` positions: a straight rise from `start` to
 *  `peak` over the first 70% of the set, then easing back down to `start`. */
export function energyArc(n, start, peak) {
  const peakAt = Math.max(0, Math.ceil(n * BUILD_SHARE) - 1);
  return Array.from({ length: n }, (_, i) =>
    i <= peakAt
      ? start + (peak - start) * (peakAt ? i / peakAt : 0)
      : peak - ((peak - start) * (i - peakAt)) / (n - 1 - peakAt)
  );
}

/** Rows reordered for flow, starting from the row whose spreadsheet row number is
 *  `startRow` (or the first usable row). Rows without a tempo or key keep their
 *  order at the end. Returns {rows, ordered, missing}. */
export function flowOrder(rows, startRow) {
  const tracks = [];
  const missing = [];
  for (const r of rows) {
    const code = camelot(r.key, r.mode);
    const energy = r.energy >= 0 && r.energy <= 1 ? r.energy : null;
    if (code && r.tempo > 0) tracks.push({ r, code, tempo: r.tempo, energy });
    else missing.push(r);
  }
  if (!tracks.length) return { rows: [...rows], ordered: 0, missing: missing.length };

  const remaining = new Set(tracks);
  let current = tracks.find((t) => t.r.row === startRow) ?? tracks[0];
  const energies = tracks.map((t) => t.energy).filter((e) => e !== null);
  // The arc starts at the first track's energy (or the set's lowest) and peaks at
  // the set's highest.
  const arc = energies.length
    ? energyArc(tracks.length, current.energy ?? Math.min(...energies), Math.max(...energies))
    : [];
  const buildSteps = Math.ceil(tracks.length * BUILD_SHARE);
  const order = [];
  for (;;) {
    order.push(current);
    remaining.delete(current);
    if (!remaining.size) break;
    const i = order.length; // position being filled
    const keyCost = (t) => KEY_STEP_COST * keyDistance(current.code, t.code);
    const tempoGap = (t, target) => Math.abs(matchedTempo(target, t.tempo) - target) / current.tempo;
    // Shape: follow the energy arc; without Energy, lean faster then slower.
    const tempoTarget = current.tempo * (1 + (i < buildSteps ? 1 : -1) * TEMPO_STEP);
    const shapeCost = (t) => (t.energy !== null ? Math.abs(t.energy - arc[i]) : tempoGap(t, tempoTarget));
    const all = [...remaining];
    const compatible = all.filter((t) => keysCompatible(current.code, t.code) && tempoCompatible(current.tempo, t.tempo));
    // With no compatible track left, take the smoothest remaining transition
    // (nearest tempo and key) so none is dropped.
    const [pool, cost] = compatible.length
      ? [compatible, (t) => shapeCost(t) + keyCost(t)]
      : [all, (t) => tempoGap(t, current.tempo) + keyCost(t)];
    current = pool.reduce((best, t) => (cost(t) < cost(best) ? t : best));
  }
  return { rows: [...order.map((t) => t.r), ...missing], ordered: order.length, missing: missing.length };
}
