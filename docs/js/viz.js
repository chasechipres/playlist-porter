// Drawing helpers for the flow preview: key colours and the energy curve.

/** Colour for a Camelot code: neighbours on the wheel get neighbouring hues,
 *  so a run of compatible keys reads as one colour family. Minor (A) and
 *  major (B) share a hue; the page tells them apart by fill. Returns
 *  {hue, minor}, or null for no code. */
export function keyHue(code) {
  const n = parseInt(code ?? "", 10);
  if (!(n >= 1 && n <= 12)) return null;
  return { hue: ((n - 1) * 30 + 150) % 360, minor: code.endsWith("A") };
}

const round = (v) => Math.round(v * 10) / 10;

/** Points for energies (null for unknown) spread evenly across the width,
 *  with `min` at the bottom and `max` at the top (default 0 and 1). Unknown
 *  values get no point. */
export function energyPoints(values, { width = 300, height = 60, pad = 4, min = 0, max = 1 } = {}) {
  const span = max > min ? max - min : 1;
  const step = values.length > 1 ? (width - 2 * pad) / (values.length - 1) : 0;
  const x0 = values.length > 1 ? pad : width / 2;
  const points = [];
  values.forEach((v, i) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return;
    const e = Math.min(1, Math.max(0, (v - min) / span));
    points.push({ i, x: round(x0 + i * step), y: round(pad + (1 - e) * (height - 2 * pad)) });
  });
  return points;
}

/** A smooth SVG path through the points (Catmull-Rom as cubic Béziers). */
export function smoothPath(points) {
  if (!points.length) return "";
  let d = `M${points[0].x} ${points[0].y}`;
  for (let k = 0; k < points.length - 1; k++) {
    const p0 = points[k - 1] ?? points[k];
    const p1 = points[k];
    const p2 = points[k + 1];
    const p3 = points[k + 2] ?? p2;
    const c1 = [round(p1.x + (p2.x - p0.x) / 6), round(p1.y + (p2.y - p0.y) / 6)];
    const c2 = [round(p2.x - (p3.x - p1.x) / 6), round(p2.y - (p3.y - p1.y) / 6)];
    d += ` C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p2.x} ${p2.y}`;
  }
  return d;
}

/** The URL of the smallest image at least `min` pixels wide, for a cover
 *  thumbnail. Images without a width (Spotify's mosaics) count as big
 *  enough. Null when there are none. */
export function pickImage(images, min = 64) {
  const usable = (images ?? []).filter((im) => im?.url);
  if (!usable.length) return null;
  const size = (im) => (Number.isFinite(im.width) ? im.width : Infinity);
  const bigEnough = usable.filter((im) => size(im) >= min).sort((a, b) => size(a) - size(b));
  return (bigEnough[0] ?? usable.sort((a, b) => size(b) - size(a))[0]).url;
}

/** A generated cover for a playlist without one: two hues from the name, so
 *  the same name always gets the same tile, and its first letter or digit. */
export function placeholderCover(name) {
  let h = 2166136261; // FNV-1a
  for (const ch of String(name ?? "")) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const a = h % 360;
  const initial = String(name ?? "").match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "♪";
  return { hues: [a, (a + 50) % 360], initial };
}
