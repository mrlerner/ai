// Seattle backyard-cottage (DADU) site rules. Pure functions; work in the browser and in Node.
// Code text lives in ../code/. Citations are to the Seattle Municipal Code (SMC) in force on 2026-12-14
// (NR chapter 23.44 as rewritten by Ord. 127376, effective 2026-01-21).

import * as G from "./geom.js";

export const ZONE = {
  family(zone) {
    const z = (zone || "").toUpperCase();
    if (/^NR|^RSL/.test(z)) return "NR";
    if (/^LR/.test(z)) return "LR";
    if (/^(MR|HR)/.test(z)) return "MF";
    if (/^(NC|C1|C2|SM|PSM|IDM|IDR|DMC|DMR|DOC|DRC|PMM|DH|MPC|SCM|UC)/.test(z)) return "COMMERCIAL";
    if (/^(IG|IB|IC|MML|II|MIC)/.test(z)) return "INDUSTRIAL";
    return "OTHER";
  },
  hasMHA: (zone) => /\(M\d?\)/.test(zone || ""),
};

const deg = (r) => (r * 180) / Math.PI;
function edgeAngle(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]); }
function angDiff(a, b) { let d = Math.abs(a - b) % Math.PI; return Math.min(d, Math.PI - d); }

// Classify each parcel edge as front, rear, side, alley, or street-side.
function classifyEdges(ring, streets, addrStreet, rows) {
  const n = ring.length;
  const edges = [];
  // What lies just outside an edge: public right of way (street or alley) from the city's legal ROW polygons.
  const rowAt = (pt) => rows && rows.find((r) => r.rings.some((rr) => G.pointInRing(pt, rr)));
  const nearestStreet = (pt) => {
    let b = null;
    for (const s of streets) if (!s.alley) for (const path of s.paths) for (let k = 0; k < path.length - 1; k++) { const d = G.distPointSeg(pt, path[k], path[k + 1]); if (!b || d < b.d) b = { d, s }; }
    return b && b.d < 50 ? b.s : null;
  };
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const ang = edgeAngle(a, b);
    const nOut = [Math.sin(ang), -Math.cos(ang)]; // ring is ccw: outward normal is to the right
    let best = null;
    for (const s of streets) {
      for (const path of s.paths) {
        for (let k = 0; k < path.length - 1; k++) {
          const p = path[k], q = path[k + 1];
          const segAng = edgeAngle(p, q);
          if (angDiff(segAng, ang) > (25 * Math.PI) / 180) continue;
          const d = G.distPointSeg(mid, p, q);
          // the street must be outside the lot, on this edge's side
          const dx = (p[0] + q[0]) / 2 - mid[0], dy = (p[1] + q[1]) / 2 - mid[1];
          const side = dx * nOut[0] + dy * nOut[1];
          const tProj = G.distPointSeg(mid, p, q);
          if (side <= 0 && tProj > 3) continue;
          const lim = s.alley ? 25 : 60;
          if (d > lim) continue;
          if (!best || d < best.d) best = { d, street: s };
        }
      }
    }
    if (rows && len > 3) {
      // probe 3 ft outside the edge at its quarter points; most probes decide
      let alley = 0, street = 0;
      // the city's lot lines and right-of-way polygons can be a few feet apart, so probe at 3 and 8 ft
      for (const t of [0.25, 0.5, 0.75]) {
        const r = [3, 8].map((d) => rowAt([a[0] + (b[0] - a[0]) * t + nOut[0] * d, a[1] + (b[1] - a[1]) * t + nOut[1] * d])).find(Boolean);
        if (r) r.alley ? alley++ : street++;
      }
      const lineBest = best;
      if (alley >= 2) best = { d: 0, street: { name: "alley", alley: true, paths: [] } };
      else if (street >= 2) {
        // right of way with no street centerline nearby is an unnamed alley (many alleys are coded as plain ROW)
        const s2 = nearestStreet(mid);
        best = { d: 0, street: s2 || { name: "alley", alley: true, paths: [] } };
      }
      else best = null;
      edges.push({ i, a, b, len, mid, ang, nOut, street: best?.street || null, dist: best?.d, lineStreet: lineBest?.street && !lineBest.street.alley ? lineBest.street : null });
      continue;
    }
    edges.push({ i, a, b, len, mid, ang, nOut, street: best?.street || null, dist: best?.d });
  }
  // If the right-of-way polygons showed no street at all, fall back to street centerlines.
  if (!edges.some((e) => e.street && !e.street.alley)) for (const e of edges) if (!e.street && e.lineStreet) e.street = e.lineStreet;
  const streetEdges = edges.filter((e) => e.street && !e.street.alley && e.len > 4);
  const norm = (s) => (s || "").toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  const addr = norm(addrStreet);
  // Front: the street edge named in the address; else the longest street edge.
  let front = null;
  if (addr) front = streetEdges.filter((e) => norm(e.street.name).includes(addr) || addr.includes(norm(e.street.name))).sort((x, y) => y.len - x.len)[0];
  if (!front) front = streetEdges.slice().sort((x, y) => y.len - x.len)[0] || null;
  const frontN = front ? front.nOut : null;
  for (const e of edges) {
    if (!front) { e.kind = "unknown"; continue; }
    const dot = e.nOut[0] * frontN[0] + e.nOut[1] * frontN[1];
    if (e.street && e.street.alley) e.kind = dot < -0.7 ? "alley" : "sidealley";
    else if (e === front || (e.street && dot > 0.9)) e.kind = "front";
    else if (e.street && dot < -0.7) e.kind = "front"; // through lot: every street side is a front (23.44.090.B)
    else if (e.street) e.kind = "streetside";
    else if (dot < -0.7) e.kind = "rear";
    else e.kind = "side";
  }
  const through = edges.some((e) => e.kind === "front" && e.nOut[0] * frontN?.[0] + e.nOut[1] * frontN?.[1] < -0.7);
  const corner = edges.some((e) => e.kind === "streetside");
  const alleyRear = edges.some((e) => e.kind === "alley");
  return { edges, front, through, corner, alleyRear };
}

// Required ADU setback per edge kind, by zone family. Returns { ft, label, cite, note }.
function setbackFor(kind, fam, lot) {
  if (fam === "NR") {
    const smallFTSA = lot.area < 5000 && lot.ftsa;
    switch (kind) {
      case "front": return { ft: 15, label: "Front", cite: "SMC 23.44.090 Table A" };
      case "rear": return { ft: 5, label: "Rear", cite: "SMC 23.44.090 Table A, footnote 3 (ADUs)" };
      case "alley": return { ft: 0, label: "Rear (alley)", cite: "SMC 23.44.090 Table A, footnote 3" };
      case "sidealley": return { ft: smallFTSA ? 3 : 5, label: "Side (alley)", cite: "SMC 23.44.090 Table A" };
      case "streetside": return { ft: smallFTSA ? 3 : 5, label: "Side street", cite: "SMC 23.44.090 Table A", note: "Corner lot: SDCI decides which street is the front." };
      default: return { ft: smallFTSA ? 3 : 5, label: "Side", cite: "SMC 23.44.090 Table A", note: smallFTSA ? "" : "5 ft average, 3 ft minimum; this tool uses 5 ft." };
    }
  }
  if (fam === "LR") {
    switch (kind) {
      case "front": return { ft: 7, label: "Front", cite: "SMC 23.45.518 Table A", note: "7 ft average, 5 ft minimum; this tool uses 7 ft." };
      case "rear": return { ft: 7, label: "Rear", cite: "SMC 23.45.518 Table A", note: "7 ft average, 5 ft minimum; this tool uses 7 ft." };
      case "alley": return { ft: 0, label: "Rear (alley)", cite: "SMC 23.45.518 Table A" };
      case "sidealley": return { ft: 5, label: "Side (alley)", cite: "SMC 23.45.518 Table A" };
      case "streetside": return { ft: 5, label: "Side street", cite: "SMC 23.45.518 Table A" };
      default: return { ft: 5, label: "Side", cite: "SMC 23.45.518 Table A" };
    }
  }
  return { ft: 5, label: kind === "front" ? "Front" : "Edge", cite: "", note: "Zone not modeled; 5 ft assumed." };
}

// Turn raw lot data (lon/lat) into a lot in local feet with setbacks and the buildable area.
export function analyzeLot(raw, { geocoded = {} } = {}) {
  const ftsa = !!raw.ftsa;
  const ll = G.openRing(raw.parcel.ring);
  const c0 = G.centroid(ll);
  const proj = G.makeProj(c0[0], c0[1]);
  // Dry-land pieces of the lot, unioned (a lot split by a zone line comes in pieces).
  const pieceRings = (raw.parcel.pieces || [[raw.parcel.ring]]).flat().map((r) => G.closeRing(G.ccw(G.openRing(r).map(proj.fwd))));
  let ring = G.ccw(ll.map(proj.fwd));
  if (pieceRings.length > 1) {
    const u = G.union(...pieceRings.map((r) => [r]));
    const biggest = u.reduce((a, b) => (G.ringArea(G.openRing(b[0])) > G.ringArea(G.openRing(a[0])) ? b : a));
    ring = G.ccw(G.openRing(biggest[0]));
  }
  const gisArea = G.ringArea(ring);
  const waterArea = (raw.parcel.waterPieces || []).flat().reduce((s, r) => s + G.ringArea(G.openRing(r).map(proj.fwd)), 0);
  const kca = Number(raw.parcel.attrs.LOT_SQFT) || 0;
  // Legal lot area from the county; the mapped dry-land polygon when the county figure includes submerged land.
  const legalArea = kca > 0 ? kca : gisArea;
  const submerged = waterArea > 50;
  const area = submerged ? gisArea : legalArea;
  const zone = raw.zoning.zone;
  const fam = ZONE.family(zone);
  const streets = raw.streets.map((s) => ({ ...s, paths: s.paths.map((p) => p.map(proj.fwd)) }));
  const addrStreet = [geocoded.StPreDir, geocoded.StName, geocoded.StType, geocoded.StDir].filter(Boolean).join(" ");
  const rows = raw.rows ? raw.rows.map((r) => ({ alley: r.alley, rings: r.rings.map((rr) => G.openRing(rr).map(proj.fwd)) })) : null;
  const cls = classifyEdges(ring, streets, addrStreet, rows);
  const lot = { proj, ring, area, legalArea, gisArea, waterArea, submerged, splitZoned: (raw.parcel.zonesOnLot || []).length > 1, zonesOnLot: raw.parcel.zonesOnLot, zone, fam, ftsa, streets, ...cls };

  // Edges along the lot's own underwater pieces are the shoreline, not a lot line.
  const waterRings = (raw.parcel.waterPieces || []).flat().map((r) => G.openRing(r).map(proj.fwd));
  for (const e of cls.edges) {
    if (waterRings.some((w) => w.some((p, i) => G.distPointSeg(e.mid, p, w[(i + 1) % w.length]) < 2))) e.kind = "water";
  }
  lot.shoreEdge = cls.edges.some((e) => e.kind === "water");
  for (const e of cls.edges) e.setback = e.kind === "water" ? { ft: 5, label: "Shoreline", cite: "SMC 23.60A", note: "Shoreline setback not modeled; 5 ft shown." } : setbackFor(e.kind === "unknown" ? "side" : e.kind, fam, lot);
  const bands = cls.edges.filter((e) => e.setback.ft > 0).map((e) => G.inwardBand(e.a, e.b, e.setback.ft, e.setback.ft));
  const parcelPoly = [G.closeRing(ring)];
  lot.envelope = G.difference(parcelPoly, ...bands);

  // Buildings on this lot: most of the outline inside the parcel.
  lot.buildings = [];
  lot.neighbors = [];
  for (const b of raw.buildings) {
    const r = G.ccw(G.openRing(b.ring).map(proj.fwd));
    const a = G.ringArea(r);
    const inside = G.mpArea(G.intersection([G.closeRing(r)], parcelPoly));
    (inside > 0.5 * a ? lot.buildings : lot.neighbors).push({ ring: r, area: a, inside });
  }
  lot.trees = raw.trees.map((t) => ({ ring: G.openRing(t.ring).map(proj.fwd), height: t.height, radius: t.radius, type: t.type }));
  lot.buildingArea = lot.buildings.reduce((s, b) => s + b.inside, 0);
  const seps = lot.buildings.map((b) => G.buffer(b.ring, 5));
  lot.buildable = seps.length ? G.difference(lot.envelope, ...seps) : lot.envelope;
  lot.attrs = raw.parcel.attrs;
  lot.zoning = raw.zoning;
  lot.eca = raw.eca;
  return lot;
}

// Choose a default spot: as deep in the lot as possible, along the rear line, away from tree crowns.
export function autoPlace(lot, design) {
  const fp0 = design.footprint;
  const rearish = lot.edges.filter((e) => e.kind === "rear" || e.kind === "alley").sort((a, b) => b.len - a.len)[0];
  const base = rearish ? rearish.ang : lot.front ? lot.front.ang : 0;
  const frontMid = lot.front ? lot.front.mid : G.centroid(lot.ring);
  const frontN = lot.front ? lot.front.nOut : [0, -1];
  const treeMp = lot.trees.map((t) => [G.closeRing(t.ring)]);
  // candidate rotations: the rear line and the three longest lot edges, each at 0/90/180/270 degrees
  const angs = [];
  const longest = lot.edges.slice().sort((a, b) => b.len - a.len).slice(0, 3).map((e) => e.ang);
  for (const a0 of [base, ...longest]) {
    for (const k of [0, 1, 2, 3]) {
      const a = a0 + (k * Math.PI) / 2;
      if (!angs.some((b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 0.02)) angs.push(a);
    }
  }
  // search only the buildable area's bounding box, on a grid that scales with its size
  const bpts = lot.buildable.flatMap((poly) => poly[0]);
  const area = Math.max(1, G.mpArea(lot.buildable));
  const step = Math.max(1, Math.min(4, Math.sqrt(area) / 45));
  const fits = [];
  if (bpts.length) {
    const xs = bpts.map((p) => p[0]), ys = bpts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (const ang of angs) {
      for (let x = x0; x <= x1; x += step) {
        for (let y = y0; y <= y1; y += step) {
          if (!G.pointInMp([x, y], lot.buildable)) continue;
          const fp = G.transform(fp0, x, y, ang);
          if (!G.ringInsideMp(fp, lot.buildable)) continue;
          const depth = -((x - frontMid[0]) * frontN[0] + (y - frontMid[1]) * frontN[1]);
          const aligned = Math.abs(Math.sin(ang - base)) < 0.02;
          fits.push({ x, y, ang, fp, score: depth - (aligned ? 0 : 0.5) });
        }
      }
    }
  }
  if (fits.length) {
    // tree overlap is costly to compute: only for the 40 deepest candidates
    fits.sort((a, b) => b.score - a.score);
    let best = null;
    for (const c of fits.slice(0, 40)) {
      let treeHit = 0;
      for (const t of treeMp) { try { treeHit += G.mpArea(G.intersection([G.closeRing(c.fp)], t)); } catch (e) { /* skip */ } }
      const score = c.score - treeHit * 0.5;
      if (!best || score > best.score) best = { x: c.x, y: c.y, ang: c.ang, score };
    }
    return { ...best, fits: true };
  }
  // Nothing fits: put it where most of it lies in the buildable area, so the user sees how close it is.
  const xs = lot.ring.map((p) => p[0]), ys = lot.ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const step2 = Math.max(2, Math.sqrt(G.ringArea(lot.ring)) / 30);
  let near = null;
  const samples = (fp) => { const pts = [G.centroid(fp), ...fp]; for (let i = 0; i < fp.length; i++) pts.push([(fp[i][0] + fp[(i + 1) % fp.length][0]) / 2, (fp[i][1] + fp[(i + 1) % fp.length][1]) / 2]); return pts; };
  for (const ang of angs.slice(0, 8)) {
    for (let x = x0; x <= x1; x += step2) {
      for (let y = y0; y <= y1; y += step2) {
        if (!G.pointInRing([x, y], lot.ring)) continue;
        const pts = samples(G.transform(fp0, x, y, ang));
        const score = pts.filter((p) => G.pointInMp(p, lot.buildable)).length * 2 + pts.filter((p) => G.pointInRing(p, lot.ring)).length;
        if (!near || score > near.score) near = { x, y, ang, score };
      }
    }
  }
  if (near) return { x: near.x, y: near.y, ang: near.ang, fits: false };
  const c = G.centroid(lot.ring);
  return { x: c[0], y: c[1], ang: base, fits: false };
}

function minDistRingToSeg(r, a, b) { return Math.min(...r.map((p) => G.distPointSeg(p, a, b))); }
function minDistRings(r1, r2) {
  let m = Infinity;
  for (const p of r1) for (let i = 0; i < r2.length; i++) m = Math.min(m, G.distPointSeg(p, r2[i], r2[(i + 1) % r2.length]));
  for (const p of r2) for (let i = 0; i < r1.length; i++) m = Math.min(m, G.distPointSeg(p, r1[i], r1[(i + 1) % r1.length]));
  return m;
}
const f1 = (v) => (Math.round(v * 10) / 10).toLocaleString();
const f0 = (v) => Math.round(v).toLocaleString();

// NR FAR by density (SMC 23.44.050 Table A), using the base values.
function nrFAR(area, units) {
  const per = area / units;
  if (per > 4000) return 0.6;
  if (per > 2200) return 0.8;
  if (per > 1600) return 1.0;
  return 1.6;
}

// Run every check for a design placed at {x, y, ang}. Returns { items, fastLane, footprint }.
export function check(lot, design, place) {
  const fp = G.transform(design.footprint, place.x, place.y, place.ang);
  const fpPoly = [G.closeRing(fp)];
  const items = [];
  const add = (o) => items.push(o);
  const fam = lot.fam;
  const z = lot.zone;
  const ecaHits = (lot.eca || []).filter((e) => e.count > 0);
  const ecaUnknown = (lot.eca || []).filter((e) => e.count === null);

  // 1. Zone
  if (fam === "NR") add({ id: "zone", group: "Zoning", status: "pass", title: `Zone ${z}: Neighborhood Residential`, detail: "Backyard cottages are allowed; up to two ADUs per lot.", cite: "SMC 23.42.022.A, C" });
  else if (fam === "LR") add({ id: "zone", group: "Zoning", status: "warn", title: `Zone ${z}: Lowrise multifamily`, detail: "ADUs are allowed, but the city's quicker permit review for pre-approved cottages covers house zones only. Lowrise setbacks, FAR and height apply.", cite: "SMC 23.42.022.A; 23.45" });
  else if (fam === "INDUSTRIAL") add({ id: "zone", group: "Zoning", status: "fail", title: `Zone ${z}: industrial`, detail: "Housing is generally not allowed in industrial zones, so an ADU is not.", cite: "SMC 23.42.022.A" });
  else add({ id: "zone", group: "Zoning", status: "warn", title: `Zone ${z}: not modeled`, detail: "ADUs are allowed wherever housing is, but this tool only models NR and Lowrise rules. Checks below use rough defaults.", cite: "SMC 23.42.022.A" });

  if (lot.splitZoned) add({ id: "split", group: "Zoning", status: "warn", title: `Lot is split between zones: ${lot.zonesOnLot.filter(Boolean).join(", ")}`, detail: "Each part of the lot follows its own zone's rules. This tool uses the zone at the address point.", cite: "SMC 23.30" });

  // 2. Setbacks
  const sbDetails = [];
  let sbFail = false;
  const groups = {};
  for (const e of lot.edges) {
    const d = minDistRingToSeg(fp, e.a, e.b);
    const k = e.setback.label;
    if (!groups[k] || d < groups[k].d) groups[k] = { d, need: e.setback.ft, cite: e.setback.cite, note: e.setback.note };
  }
  const inside = G.ringInsideMp(fp, [[G.closeRing(lot.ring)]]);
  for (const [k, g] of Object.entries(groups)) {
    const ok = g.d + 0.05 >= g.need;
    if (!ok) sbFail = true;
    sbDetails.push(`${k}: ${f1(g.d)} ft (needs ${g.need})`);
  }
  if (!inside) sbFail = true;
  const near = Object.values(groups).some((g) => g.d - g.need < 2);
  add({
    id: "setbacks", group: "Zoning", status: !inside ? "fail" : sbFail ? "fail" : near || lot.shoreEdge ? "warn" : "pass",
    title: !inside ? "Cottage crosses the lot line" : sbFail ? "Too close to a lot line" : "Setbacks met",
    detail: sbDetails.join(" · ") + (near && !sbFail ? ". Within 2 ft of a setback: the city will want a survey." : "") + (lot.shoreEdge ? " The lot runs into the water: the shoreline setback (SMC 23.60A) is likely larger and is not modeled here." : "") + (lot.corner ? " Corner lot: SDCI picks the front." : "") + (lot.through ? " Through lot: both street sides are fronts." : ""),
    cite: fam === "LR" ? "SMC 23.45.518" : "SMC 23.44.090",
  });

  // 3. Separation from other structures on the lot
  let minSep = Infinity, overlap = false;
  for (const b of lot.buildings) {
    const d = minDistRings(fp, b.ring);
    try { if (G.mpArea(G.intersection(fpPoly, [G.closeRing(b.ring)])) > 1) overlap = true; } catch (e) { /* ignore */ }
    minSep = Math.min(minSep, d);
  }
  if (lot.buildings.length) add({
    id: "separation", group: "Zoning", status: overlap ? "fail" : minSep < 5 ? "fail" : minSep < 7 ? "warn" : "pass",
    title: overlap ? "Overlaps an existing building" : minSep < 5 ? "Too close to an existing building" : "Separation from the house met",
    detail: (overlap ? "Move it off the existing structure." : `${f1(minSep)} ft from the nearest building on the lot (needs 5). Building outlines are from the city's 2023 map; eaves may be closer.`) + (lot.buildings.length > 1 ? ` The lot already has ${lot.buildings.length} buildings; removing a garage or shed may open up room.` : ""),
    cite: fam === "LR" ? "SMC 23.45.519" : "SMC 23.44.100",
  });

  // 4. Lot coverage (NR)
  const covNew = G.ringArea(fp);
  const covTotal = lot.buildingArea + covNew;
  if (fam === "NR") {
    const pct = covTotal / lot.area;
    add({ id: "coverage", group: "Zoning", status: pct > 0.5 ? "fail" : pct > 0.45 ? "warn" : "pass", title: `Lot coverage ${Math.round(pct * 100)}% (max 50%)`, detail: `${f0(lot.buildingArea)} sf existing + ${f0(covNew)} sf cottage on ${f0(lot.area)} sf${lot.submerged ? " of dry land (submerged land doesn't count)" : ""}. Unenclosed porches and decks under 36 in. may not count.`, cite: "SMC 23.44.080.A" });
  }

  // 5. Floor area ratio
  const exist = Number(lot.attrs.GRSS_SQFT) || 0;
  const unitsNow = Math.max(1, Number(lot.attrs.NR_UNITS) || 1);
  const unitsAfter = unitsNow + 1;
  if (fam === "NR" || fam === "LR") {
    let far, cap, cite;
    const A = lot.legalArea;
    if (fam === "NR") { far = nrFAR(lot.area, unitsAfter); cap = Math.max(far * A, A < 5000 ? 2500 : 0); cite = "SMC 23.44.050 Table A"; }
    else { far = /^LR1/.test(z) ? (ZONE.hasMHA(z) ? 1.3 : 1.0) : /^LR2/.test(z) ? (ZONE.hasMHA(z) ? 1.4 : 1.1) : (ZONE.hasMHA(z) ? 1.8 : 1.2); cap = far * A; cite = "SMC 23.45.510 Table A"; }
    const tot = exist + design.gfa;
    const subNote = lot.submerged ? ` The county's ${f0(A)} sf includes about ${f0(lot.waterArea)} sf under water (dry land is about ${f0(lot.gisArea)} sf); ask SDCI which area counts for FAR.` : "";
    add({ id: "far", group: "Zoning", status: tot > cap ? "fail" : tot > cap * 0.9 || lot.submerged ? "warn" : "pass", title: `Floor area ${f0(tot)} of ${f0(cap)} sf allowed`, detail: `FAR ${far} on ${f0(A)} sf${fam === "NR" && A < 5000 ? " (lots under 5,000 sf get at least 2,500 sf)" : ""}. Existing ${f0(exist)} sf is the county assessor's figure; basements may be exempt.${subNote}`, cite });
  }

  // 6. Density (NR)
  if (fam === "NR") {
    const ecaBlocks = ecaHits.some((e) => ["wet", "rip", "steep"].includes(e.key));
    let maxU = Math.floor(lot.area / 1250);
    if (lot.area < 5000 && !ecaBlocks) maxU = Math.max(maxU, 4);
    add({ id: "density", group: "Zoning", status: unitsAfter > maxU ? "fail" : "pass", title: `${unitsAfter} homes on the lot (up to ${maxU})`, detail: `The county lists ${unitsNow} existing unit${unitsNow > 1 ? "s" : ""}. One home per 1,250 sf of lot${lot.area < 5000 ? "; lots under 5,000 sf may have four" : ""}. No more than two ADUs per lot.`, cite: "SMC 23.44.060; 23.42.022.C" });
  }

  // 7. ADU size
  const sizeCap = design.beds >= 3 ? 1200 : 1000;
  add({ id: "size", group: "Zoning", status: design.gfa > sizeCap ? "fail" : "pass", title: `Cottage ${f0(design.gfa)} sf (max ${f0(sizeCap)})`, detail: `${design.beds >= 3 ? "Three or more" : "Up to two"} bedrooms.${fam === "LR" ? " In Lowrise near frequent transit, up to 1,500 sf may be allowed." : ""}`, cite: "SMC 23.42.022.G" });

  // 8. Height
  const base = fam === "LR" || fam === "NR" ? 32 : null;
  if (base) {
    const allowance = design.roof === "gable" ? 5 : design.roof === "shed" ? 3 : 0;
    const lim = base + allowance;
    const slope = place.slopeFt || 0;
    add({ id: "height", group: "Zoning", status: design.height + slope / 2 > lim ? "fail" : "pass", title: `Height ${f1(design.height)} ft (limit ${base}${allowance ? ` + ${allowance} for the roof` : ""})`, detail: `Measured from average grade.${slope ? ` Ground falls about ${f1(slope)} ft across the footprint.` : ""}`, cite: fam === "LR" ? "SMC 23.45.514" : "SMC 23.44.070" });
  }

  // 9. Amenity area
  if (fam === "NR" || fam === "LR") {
    const open = lot.area - covTotal;
    add({ id: "amenity", group: "Zoning", status: open < 0.2 * lot.area ? "fail" : "pass", title: `Open yard ${Math.round((open / lot.area) * 100)}% (needs 20%)`, detail: "Required amenity area is 20% of the lot, outdoors and reachable by each home. Paving and decks may count; driveways do not.", cite: fam === "LR" ? "SMC 23.45.522.A" : "SMC 23.44.110.A" });
  }

  // 10. Trees
  const hits = [];
  const buf = G.buffer(fp, 5);
  for (const t of lot.trees) {
    let a = 0;
    try { a = G.mpArea(G.intersection(buf, [G.closeRing(t.ring)])); } catch (e) { /* skip */ }
    if (a > 4) hits.push({ ...t, a });
  }
  if (hits.length) {
    const tall = hits.reduce((m, t) => Math.max(m, t.height || 0), 0);
    add({ id: "trees", group: "Site", status: "warn", title: `${hits.length} tree canopy${hits.length > 1 ? " areas" : ""} over or within 5 ft`, detail: `Tallest about ${f0(tall)} ft (2021 city canopy map). Expect an arborist report and tree protection; removing a Tier 1–2 tree needs approval.`, cite: "SMC 25.11; SDCI Tips 242B–D" });
  } else add({ id: "trees", group: "Site", status: "pass", title: "No tree canopy over the cottage", detail: "Based on the city's 2021 canopy map. Small trees and new growth won't show.", cite: "SMC 25.11" });

  // 10b. Tree planting points (NR)
  if (fam === "NR") {
    const per = lot.area / unitsAfter;
    const ptsPer = per > 4000 ? 500 : per > 2200 ? 600 : per > 1600 ? 675 : 750;
    const pts = Math.ceil(lot.area / ptsPer);
    const minTrees = Math.ceil(lot.area / 2500);
    add({ id: "treepts", group: "Site", status: "warn", title: `Tree points: ${pts} needed`, detail: `New homes must plant or keep trees worth ${pts} points (1 per ${ptsPer} sf of lot), or at least ${minTrees} new trees, whichever gives more trees. Existing trees you keep count. Show them on the site plan.`, cite: "SMC 23.44.120" });
  }

  // 11. Critical areas
  if (ecaHits.length) add({ id: "eca", group: "Site", status: "warn", title: `Critical area: ${ecaHits.map((e) => e.name).join(", ")}`, detail: "The lot touches a mapped environmentally critical area. Expect extra review (and a geotechnical report for slopes or liquefaction). Lots like this don't get the city's quicker permit review for pre-approved designs.", cite: "SMC 25.09" });
  else if (ecaUnknown.length) add({ id: "eca", group: "Site", status: "warn", title: "Critical areas: could not check", detail: `No answer from: ${ecaUnknown.map((e) => e.name).join(", ")}.`, cite: "SMC 25.09" });
  else add({ id: "eca", group: "Site", status: "pass", title: "No mapped critical areas", detail: "Checked slopes, landslides, liquefaction, flood, wetland, riparian, peat, habitat and old landfills.", cite: "SMC 25.09" });

  // 12. Shoreline and historic districts
  if (lot.zoning.shoreline) add({ id: "shore", group: "Site", status: "warn", title: `Shoreline district (${lot.zoning.shoreline})`, detail: "ADUs in the Shoreline District must meet the shoreline code; expect a shoreline exemption or permit.", cite: "SMC 23.42.022.A; 23.60A" });
  if (lot.zoning.historic) add({ id: "hist", group: "Site", status: "warn", title: `Historic district: ${lot.zoning.historic}`, detail: "Exterior changes need a certificate of approval from the district board.", cite: "SMC 23.66" });

  // 13. Fast lane
  // earth disturbed: footprint plus about 2 ft of over-dig around the foundation
  const perim = fp.reduce((s2, p, i) => s2 + Math.hypot(fp[(i + 1) % fp.length][0] - p[0], fp[(i + 1) % fp.length][1] - p[1]), 0);
  const disturb = covNew + perim * 2;
  const reasons = [];
  if (fam !== "NR") reasons.push("it is zoned for apartments and townhouses, not single houses");
  if (ecaHits.length) reasons.push(`the city maps part of it as sensitive ground (${ecaHits.map((e) => e.name.toLowerCase()).join(", ")})`);
  if (disturb > 750) reasons.push(`building it would likely dig up more than 750 sq ft of ground (about ${f0(disturb)})`);
  if (lot.zoning.shoreline) reasons.push("it is within 200 feet of the shoreline");
  const fastLane = { eligible: reasons.length === 0 && design.preapproved, reasons, eca: ecaHits.length > 0, shoreline: !!lot.zoning.shoreline };
  // Permit time, from the city's records of backyard cottage permits applied for in 2022-24 (application to
  // issue; tools/permit_times in backtest/permit_times.json): median and middle half.
  fastLane.estimate = fastLane.eligible ? { med: 55, lo: 33, hi: 78, n: 174, kind: "quick" }
    : fastLane.eca ? { med: 163, lo: 100, hi: 208, n: 49, kind: "eca" }
    : { med: 147, lo: 86, hi: 215, n: 1085, kind: "full" };

  // 14. Things the city will check that this tool can't
  add({ id: "drain", group: "Also reviewed", status: "info", title: "Drainage and side sewer", detail: "The city checks on-site stormwater controls for the new roof and paving, and the side sewer connection.", cite: "SMC 22.805" });
  add({ id: "addr", group: "Also reviewed", status: "info", title: "New address", detail: "The city assigns the cottage its own address during review; plans must then show it on every sheet. Most past cottage permits got this comment.", cite: "" });
  add({ id: "survey", group: "Also reviewed", status: "info", title: "Site plan from a survey", detail: "Lot lines here are the county's map, accurate to a few feet. The permit site plan should come from a survey.", cite: "" });

  return { items, fastLane, footprint: fp, disturb };
}

export const summarize = (items) => ({
  fail: items.filter((i) => i.status === "fail").length,
  warn: items.filter((i) => i.status === "warn").length,
  pass: items.filter((i) => i.status === "pass").length,
});
