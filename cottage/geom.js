// Plane geometry in local feet. Works in the browser and in Node.
// Rings are arrays of [x, y]; polygons for the clipping library are [ring, ...holes].

let PC = null; // polygon-clipping library, injected
export function setClipper(lib) { PC = lib; }

const FT = 3.280839895;

// Local tangent-plane projection around (lon0, lat0), x east and y north, in feet.
export function makeProj(lon0, lat0) {
  const p = (lat0 * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p);
  const mLon = 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p);
  return {
    lon0, lat0,
    fwd: ([lon, lat]) => [(lon - lon0) * mLon * FT, (lat - lat0) * mLat * FT],
    inv: ([x, y]) => [lon0 + x / FT / mLon, lat0 + y / FT / mLat],
  };
}

export const openRing = (r) => {
  const n = r.length;
  return n > 1 && r[0][0] === r[n - 1][0] && r[0][1] === r[n - 1][1] ? r.slice(0, -1) : r.slice();
};
export const closeRing = (r) => [...r, r[0]];

export function signedArea(r) {
  let a = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}
export const ringArea = (r) => Math.abs(signedArea(r));
export const ccw = (r) => (signedArea(r) < 0 ? r.slice().reverse() : r.slice());

export function centroid(r0) {
  // shift to the first vertex so lon/lat rings keep their precision
  const [ox, oy] = r0[0];
  const r = r0.map(([x, y]) => [x - ox, y - oy]);
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % n];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-18) return r0[0];
  return [ox + cx / (3 * a), oy + cy / (3 * a)];
}

// Area of a multipolygon [[ring, holes...], ...]
export function mpArea(mp) {
  let a = 0;
  for (const poly of mp) poly.forEach((ring, i) => (a += (i ? -1 : 1) * ringArea(openRing(ring))));
  return a;
}

// polygon-clipping can fail on nearly degenerate input; retry with coordinates snapped to a coarser grid.
const snap = (g, q) => (typeof g[0] === "number" ? [Math.round(g[0] / q) * q, Math.round(g[1] / q) * q] : g.map((x) => snap(x, q)));
function safe(op, args) {
  for (const q of [0, 0.001, 0.01, 0.05]) {
    try { return op(...(q ? args.map((a) => snap(a, q)) : args)); } catch (e) { /* try a coarser grid */ }
  }
  throw new Error("polygon clipping failed");
}
export const union = (...polys) => (polys.length ? safe(PC.union, polys) : []);
export const difference = (a, ...b) => (b.length ? safe(PC.difference, [a, ...b]) : a);
export const intersection = (a, b) => safe(PC.intersection, [a, b]);

export function pointInRing([x, y], r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function pointInMp(pt, mp) {
  for (const poly of mp) {
    if (!pointInRing(pt, openRing(poly[0]))) continue;
    if (poly.slice(1).some((h) => pointInRing(pt, openRing(h)))) continue;
    return true;
  }
  return false;
}

function segCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

// True if ring `r` lies inside multipolygon `mp` (all vertices in, no edge crossings).
export function ringInsideMp(r, mp) {
  if (!r.every((p) => pointInMp(p, mp))) return false;
  for (const poly of mp)
    for (const ring of poly) {
      const o = openRing(ring);
      for (let i = 0; i < o.length; i++) {
        const c = o[i], d = o[(i + 1) % o.length];
        for (let k = 0; k < r.length; k++) if (segCross(r[k], r[(k + 1) % r.length], c, d)) return false;
      }
    }
  return true;
}

export function rectRing(cx, cy, w, d, ang) {
  // w along local x (rotated by ang), d along local y
  const c = Math.cos(ang), s = Math.sin(ang);
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

export function transform(pts, cx, cy, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return pts.map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

// Outward buffer of a ring by distance `d` (union of ring, edge bands and vertex octagons).
export function buffer(ring, d) {
  const r = ccw(openRing(ring));
  const parts = [[closeRing(r)]];
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-6) continue;
    const nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L; // outward for ccw
    parts.push([closeRing([a, b, [b[0] + nx * d, b[1] + ny * d], [a[0] + nx * d, a[1] + ny * d]])]);
    const oct = [];
    for (let k = 0; k < 8; k++) oct.push([a[0] + d * Math.cos((k * Math.PI) / 4 + Math.PI / 8) / Math.cos(Math.PI / 8), a[1] + d * Math.sin((k * Math.PI) / 4 + Math.PI / 8) / Math.cos(Math.PI / 8)]);
    parts.push([closeRing(oct)]);
  }
  return union(...parts);
}

// Band of width d inside the edge a->b of a ccw ring (inward normal is to the left).
export function inwardBand(a, b, d, extend = 0) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
  const nx = -uy, ny = ux;
  const a2 = [a[0] - ux * extend, a[1] - uy * extend], b2 = [b[0] + ux * extend, b[1] + uy * extend];
  return [closeRing([a2, b2, [b2[0] + nx * d, b2[1] + ny * d], [a2[0] + nx * d, a2[1] + ny * d]])];
}

export function distPointSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function distPointPolyline(p, line) {
  let m = Infinity;
  for (let i = 0; i < line.length - 1; i++) m = Math.min(m, distPointSeg(p, line[i], line[i + 1]));
  return m;
}
