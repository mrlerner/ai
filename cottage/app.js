import * as G from "./geom.js";
import { suggest, geocode, fetchLot, elevations } from "./lot.js";
import { analyzeLot, autoPlace, check, summarize } from "./rules.js?v=7";
import { DESIGNS, byId } from "./designs.js";

G.setClipper(window.polygonClipping);
const C = window.Cesium;
const M = 0.3048; // feet to meters
const $ = (id) => document.getElementById(id);

// ---------- viewer ----------
// config.local.json (not published): { "googleMapTilesKey": "...", "examples": [["label", "address"], ...] }
let GOOGLE_KEY = null, EXAMPLES = [];
try {
  const cfg = await (await fetch("config.local.json", { cache: "no-store" })).json();
  GOOGLE_KEY = cfg.googleMapTilesKey || null;
  EXAMPLES = cfg.examples || [];
} catch (e) { /* no local config */ }

const viewer = new C.Viewer("cesium", {
  baseLayer: new C.ImageryLayer(new C.UrlTemplateImageryProvider({
    url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maximumLevel: 19, credit: "Imagery: Esri, Maxar, Earthstar Geographics",
  })),
  terrainProvider: new C.EllipsoidTerrainProvider(),
  baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false,
  animation: false, timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
});
viewer.scene.globe.depthTestAgainstTerrain = false;
viewer.scene.postProcessStages.fxaa.enabled = true;
viewer.scene.globe.maximumScreenSpaceError = 1.5;
viewer.scene.skyAtmosphere.show = true;
viewer.camera.setView({ destination: C.Cartesian3.fromDegrees(-122.335, 47.585, 16000), orientation: { heading: 0, pitch: C.Math.toRadians(-50), roll: 0 } });
let tileset = null;
let mode = "imagery";
if (GOOGLE_KEY) {
  try {
    tileset = await C.createGooglePhotorealistic3DTileset({ key: GOOGLE_KEY }, {
      // Cesium's defaults left the yard as a blurry low-detail tile at close range; these settings refine it
      maximumScreenSpaceError: 3, dynamicScreenSpaceError: false, foveatedScreenSpaceError: false,
    });
    viewer.scene.primitives.add(tileset);
    viewer.scene.globe.show = false;
    mode = "google";
  } catch (e) { console.warn("Google 3D tiles failed; using imagery", e); }
}
$("mode").textContent = mode === "google" ? "Google photorealistic 3D" : "Satellite imagery + city building outlines";

// ---------- state ----------
const S = { lot: null, raw: null, design: byId("moa"), place: null, base: 0, ents: [], cottage: [], lotEnts: [], dragging: false, results: {} };

const ll = (p, h = 0) => { const [lon, lat] = S.lot.proj.inv(p); return C.Cartesian3.fromDegrees(lon, lat, S.base + h * M); };
const lls = (ring, h = 0) => ring.map((p) => ll(p, h));
function clearEnts(list) { for (const e of list) viewer.entities.remove(e); list.length = 0; }
const render = () => viewer.scene.requestRender();

// ---------- address search ----------
let sugTimer = null, sugList = [], sugIdx = -1;
$("addr").addEventListener("input", (ev) => {
  clearTimeout(sugTimer);
  const v = ev.target.value;
  sugTimer = setTimeout(async () => {
    try { sugList = await suggest(v); } catch (e) { sugList = []; }
    sugIdx = -1;
    showSuggest();
  }, 180);
});
$("addr").addEventListener("keydown", (ev) => {
  if (ev.key === "ArrowDown") { sugIdx = Math.min(sugIdx + 1, sugList.length - 1); showSuggest(); ev.preventDefault(); }
  else if (ev.key === "ArrowUp") { sugIdx = Math.max(sugIdx - 1, -1); showSuggest(); ev.preventDefault(); }
  else if (ev.key === "Enter") {
    const s = sugList[sugIdx >= 0 ? sugIdx : 0];
    hideSuggest();
    go(s ? s.text : $("addr").value, s?.magicKey);
  } else if (ev.key === "Escape") hideSuggest();
});
document.addEventListener("click", (ev) => { if (!$("suggest").contains(ev.target) && ev.target !== $("addr")) hideSuggest(); });
if (EXAMPLES.length) {
  const ex = $("examples");
  ex.innerHTML = "Try " + EXAMPLES.map((e, i) => `<a data-i="${i}">${e[0]}</a>`).join(" · ");
  ex.style.display = "block";
  for (const a of ex.querySelectorAll("a")) a.addEventListener("click", () => { const e = EXAMPLES[+a.dataset.i]; $("addr").value = e[1]; hideSuggest(); go(e[1]); });
}
function showSuggest() {
  const box = $("suggest");
  box.innerHTML = "";
  if (!sugList.length) { box.style.display = "none"; return; }
  sugList.forEach((s, i) => {
    const d = document.createElement("div");
    d.textContent = s.text.replace(/, USA$/, "");
    if (i === sugIdx) d.className = "active";
    d.addEventListener("click", () => { $("addr").value = d.textContent; hideSuggest(); go(s.text, s.magicKey); });
    box.appendChild(d);
  });
  box.style.display = "block";
}
function hideSuggest() { $("suggest").style.display = "none"; }
const status = (t) => { $("status").textContent = t || ""; };

// ---------- load a lot ----------
let loadSeq = 0;
async function go(text, magicKey) {
  if (!text || !text.trim()) return;
  const seq = ++loadSeq;
  status("Finding the address…");
  $("verdict").style.display = "none";
  $("checks").innerHTML = "";
  try {
    const g = await geocode(text, magicKey);
    if (seq !== loadSeq) return;
    if (!g) { status("Couldn't find that address in Seattle. Try the full street address."); return; }
    if (!/Seattle/i.test(g.label) && !/Seattle/i.test(g.attrs?.City || "")) { status(`That's ${g.label}. This tool covers the City of Seattle only.`); return; }
    $("addr").value = g.label.replace(/, Washington, /, ", WA ");
    const raw = await fetchLot(g.lon, g.lat, (s) => seq === loadSeq && status(s + "…"));
    if (seq !== loadSeq) return;
    S.raw = raw;
    S.lot = analyzeLot(raw, { geocoded: g.attrs });
    status("");
    await setBase();
    drawLot();
    showLotFacts();
    $("controls").style.display = "flex";
    $("dh").style.display = "block";
    $("legend").style.display = "block";
    rankDesigns();
    choose(bestDesign(), true);
    if (mode === "google") status("Finding a clear view past the trees…");
    await pickHeading();
    if (seq !== loadSeq) return;
    status("");
    flyHome();
  } catch (e) {
    console.error(e);
    if (seq !== loadSeq) return;
    status(e.code === "noparcel" ? "No Seattle tax parcel at that point. Is it inside city limits?" : "Something went wrong reading the city's map services. Try again in a moment.");
  }
}

// Ground height under the lot (meters above the ellipsoid). Flat ellipsoid in imagery mode.
async function setBase() {
  // Ground height for the cottage and overlays. In Google mode the mesh includes roofs and tree tops,
  // so sample a grid of yard points (inside the lot, away from buildings) and take a low percentile.
  S.base = 0;
  S.edge = null;
  if (mode !== "google") return;
  const L = S.lot;
  const xs = L.ring.map((p) => p[0]), ys = L.ring.map((p) => p[1]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const step = Math.max(4, span / 10);
  const bmp = L.buildings.map((b) => b.ring);
  const pts = [];
  for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step)
    for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step)
      if (G.pointInRing([x, y], L.ring) && !bmp.some((b) => G.pointInRing([x, y], b))) pts.push([x, y]);
  if (!pts.length) pts.push(G.centroid(L.ring));
  try {
    const carts = pts.slice(0, 60).map((p) => { const [lon, lat] = L.proj.inv(p); return C.Cartographic.fromDegrees(lon, lat); });
    const hs = (await viewer.scene.sampleHeightMostDetailed(carts)).map((c) => c.height).filter(Number.isFinite).sort((a, b) => a - b);
    if (hs.length) S.base = hs[Math.floor(hs.length * 0.15)];
    // Ground just outside the lot line, for the skirt that hides the cut edge of the photo mesh.
    const ring = L.ring, cw = G.signedArea(ring) < 0, edge = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const nx = (b[1] - a[1]) / len * (cw ? -1 : 1), ny = -(b[0] - a[0]) / len * (cw ? -1 : 1); // outward normal
      const steps = Math.max(1, Math.ceil(len / 6));
      for (let j = 0; j < steps; j++) {
        const t = j / steps, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        edge.push({ p, q: [p[0] + nx * 1.5, p[1] + ny * 1.5] });
      }
    }
    edge.push({ ...edge[0] });
    const eh = await viewer.scene.sampleHeightMostDetailed(edge.map((e) => { const [lon, lat] = L.proj.inv(e.q); return C.Cartographic.fromDegrees(lon, lat); }));
    S.edge = edge.map((e, i) => ({ p: e.p, h: Number.isFinite(eh[i].height) ? Math.min(eh[i].height, S.base + 6) : S.base }));
  } catch (e) { console.warn("height sample failed", e); }
}

function showLotFacts() {
  const L = S.lot, a = L.attrs;
  const parts = [
    `<b>${L.zone}</b> zone`,
    `<b>${Math.round(L.legalArea).toLocaleString()}</b> sf lot${L.submerged ? ` (${Math.round(L.gisArea).toLocaleString()} sf dry)` : ""}`,
    `${a.NR_UNITS || 1} home${(a.NR_UNITS || 1) > 1 ? "s" : ""} now`,
    a.YR_BUILT_MAX ? `built ${a.YR_BUILT_MAX}` : null,
    L.alleyRear ? "alley in back" : null,
    L.corner ? "corner lot" : null,
  ].filter(Boolean);
  $("lotfacts").innerHTML = parts.join(" · ");
  $("lotfacts").style.display = "block";
}

// ---------- drawing ----------
function polyHierarchy(poly) {
  const [outer, ...holes] = poly;
  return new C.PolygonHierarchy(lls(G.openRing(outer)), holes.map((h) => new C.PolygonHierarchy(lls(G.openRing(h)))));
}

// A fixed afternoon light from the southwest, so the cottage reads well at any clock time.
function setLight() {
  const center = ll(G.centroid(S.lot.ring));
  const m = C.Transforms.eastNorthUpToFixedFrame(center);
  const east = C.Matrix4.getColumn(m, 0, new C.Cartesian4()), north = C.Matrix4.getColumn(m, 1, new C.Cartesian4()), up = C.Matrix4.getColumn(m, 2, new C.Cartesian4());
  const d = new C.Cartesian3(0.45 * east.x + 0.55 * north.x - 0.7 * up.x, 0.45 * east.y + 0.55 * north.y - 0.7 * up.y, 0.45 * east.z + 0.55 * north.z - 0.7 * up.z);
  viewer.scene.light = new C.DirectionalLight({ direction: C.Cartesian3.normalize(d, d), intensity: 2.2 });
}

// The lot minus its existing buildings, cut into grid cells so each piece is a simple ring
// (Cesium clipping polygons take no holes).
function yardPieces(L) {
  const houses = L.buildings.map((b) => [G.closeRing(b.ring)]);
  let yard = [[G.closeRing(L.ring)]];
  for (const h of houses) yard = G.difference(yard, h);
  const xs = L.ring.map((p) => p[0]), ys = L.ring.map((p) => p[1]);
  const cell = Math.max(12, Math.sqrt(G.ringArea(L.ring)) / 6);
  const out = [];
  for (let x = Math.min(...xs); x < Math.max(...xs); x += cell)
    for (let y = Math.min(...ys); y < Math.max(...ys); y += cell) {
      const sq = [[[x, y], [x + cell, y], [x + cell, y + cell], [x, y + cell], [x, y]]];
      for (const p of G.intersection(yard, sq)) {
        if (G.ringArea(p[0]) < 1) continue;
        if (p.length === 1) out.push(G.openRing(p[0]));
        else for (const q of G.difference([[p[0]]], p.slice(1).map((h) => [h])) ) if (q.length === 1) out.push(G.openRing(q[0]));
      }
    }
  return out;
}

function drawLot() {
  clearEnts(S.lotEnts);
  const L = S.lot;
  setLight();
  const add = (o) => { const e = viewer.entities.add(o); S.lotEnts.push(e); return e; };
  const cls = mode === "google" ? C.ClassificationType.CESIUM_3D_TILE : C.ClassificationType.TERRAIN;
  // setback band: lot minus envelope
  const band = G.difference([[G.closeRing(L.ring)]], L.envelope);
  if (mode === "google") {
    // The photo mesh is cut away over the yard (see yardClip), so draw the yard as a flat floor at ground height
    // with the setback and buildable tints on it.
    S.yard = yardPieces(L);
    for (const r of S.yard) add({ polygon: { hierarchy: new C.PolygonHierarchy(lls(r)), height: S.base, material: C.Color.fromCssColorString("#8a9a72") } });
    if (S.edge) add({ wall: { positions: S.edge.map((e) => ll(e.p)), minimumHeights: S.edge.map(() => S.base - 1), maximumHeights: S.edge.map((e) => Math.max(S.base, e.h)), material: C.Color.fromCssColorString("#6b5a45") } });
    for (const p of band) add({ polygon: { hierarchy: polyHierarchy(p), height: S.base + 0.03, material: C.Color.fromCssColorString("#e74c3c").withAlpha(0.32) } });
    for (const p of L.buildable) add({ polygon: { hierarchy: polyHierarchy(p), height: S.base + 0.03, material: C.Color.fromCssColorString("#2ecc71").withAlpha(0.38) } });
  } else {
    for (const p of band) add({ polygon: { hierarchy: polyHierarchy(p), material: C.Color.fromCssColorString("#e74c3c").withAlpha(0.32), classificationType: cls } });
    for (const p of L.buildable) add({ polygon: { hierarchy: polyHierarchy(p), material: C.Color.fromCssColorString("#2ecc71").withAlpha(0.38), classificationType: cls } });
  }
  add({ polyline: { positions: lls([...L.ring, L.ring[0]], mode === "google" ? 0.2 : 0), width: 4, material: new C.PolylineGlowMaterialProperty({ glowPower: 0.25, color: C.Color.fromCssColorString("#ffd34d") }), clampToGround: mode !== "google" } });
  // edge labels: one per side of the lot (the longest edge among those facing the same way)
  const shown = [];
  for (const e of L.edges.slice().sort((a, b) => b.len - a.len)) {
    if (e.len < 10) continue;
    if (shown.some((o) => o.setback.label === e.setback.label && o.nOut[0] * e.nOut[0] + o.nOut[1] * e.nOut[1] > 0.8)) continue;
    shown.push(e);
  }
  for (const e of shown) {
    const inset = Math.max(e.setback.ft / 2, 3);
    const p = [e.mid[0] - e.nOut[0] * inset, e.mid[1] - e.nOut[1] * inset];
    add({ position: ll(p, 1), label: { text: `${e.setback.label} ${e.setback.ft} ft`, font: "600 13px sans-serif", fillColor: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE, disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: new C.NearFarScalar(60, 1.1, 600, 0.6), pixelOffset: new C.Cartesian2(0, 0) } });
  }
  if (mode !== "google") drawContext();
  render();
}

// Without photorealistic tiles: extrude buildings from city outlines and draw tree canopies.
function drawContext() {
  const L = S.lot;
  const add = (o) => { const e = viewer.entities.add(o); S.lotEnts.push(e); return e; };
  const gross = Number(L.attrs.GRSS_SQFT) || 0;
  for (const b of L.buildings) {
    const stories = Math.min(3, Math.max(1, Math.round(gross / Math.max(b.area, 1)) || 1));
    add({ polygon: { hierarchy: new C.PolygonHierarchy(lls(b.ring)), height: 0, extrudedHeight: (stories * 10 + 5) * M, material: C.Color.fromCssColorString("#f4efe6").withAlpha(0.92), outline: true, outlineColor: C.Color.fromCssColorString("#8a8174") } });
  }
  for (const b of L.neighbors.filter((b) => b.ring.some((p) => G.distPointPolyline(p, [...L.ring, L.ring[0]]) < 45))) add({ polygon: { hierarchy: new C.PolygonHierarchy(lls(b.ring)), height: 0, extrudedHeight: 22 * M, material: C.Color.fromCssColorString("#eef0f2").withAlpha(0.35), outline: true, outlineColor: C.Color.WHITE.withAlpha(0.6) } });
  for (const t of L.trees) {
    const c = G.centroid(t.ring);
    const r = Math.sqrt(G.ringArea(t.ring) / Math.PI);
    const h = Math.max(t.height || 20, 8);
    if (G.distPointPolyline(c, [...L.ring, L.ring[0]]) > 40 && !G.pointInRing(c, L.ring)) continue;
    add({ position: ll(c, h * 0.62), ellipsoid: { radii: new C.Cartesian3(r * 0.85 * M, r * 0.85 * M, h * 0.38 * M), material: C.Color.fromCssColorString("#3f7d3a").withAlpha(0.32) } });
    add({ position: ll(c, h * 0.11), cylinder: { length: h * 0.22 * M, topRadius: 0.5 * M, bottomRadius: 0.7 * M, material: C.Color.fromCssColorString("#5b4330") } });
  }
}

// Build the cottage from its design volumes at S.place.
function drawCottage(status) {
  clearEnts(S.cottage);
  const d = S.design, P = S.place;
  const add = (o) => { const e = viewer.entities.add(o); e.isCottage = true; S.cottage.push(e); return e; };
  const wallC = C.Color.fromCssColorString(d.color);
  const roofC = C.Color.fromCssColorString(d.trim);
  const tf = (pts) => G.transform(pts, P.x, P.y, P.ang);
  const lift = 0.02; // tiny lift avoids z-fighting with the ground
  for (const v of d.volumes) {
    const xs = v.ring.map((p) => p[0]), ys = v.ring.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const ym = (y0 + y1) / 2;
    if (v.open) {
      // covered porch or carport: roof slab on four posts
      const rr = tf([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      const top = v.roof === "shed" ? v.wall : v.top;
      add({ polygon: { hierarchy: new C.PolygonHierarchy(lls(rr, top)), height: S.base + (top - 0.6) * M, extrudedHeight: S.base + top * M, material: roofC } });
      for (const [px, py] of [[x0 + 0.4, y0 + 0.4], [x1 - 0.4, y0 + 0.4], [x1 - 0.4, y1 - 0.4], [x0 + 0.4, y1 - 0.4]]) {
        const post = tf([[px - 0.25, py - 0.25], [px + 0.25, py - 0.25], [px + 0.25, py + 0.25], [px - 0.25, py + 0.25]]);
        add({ polygon: { hierarchy: new C.PolygonHierarchy(lls(post)), height: S.base, extrudedHeight: S.base + top * M, material: roofC } });
      }
      continue;
    }
    let wallPts, wallH, roofs = [];
    if (v.roof === "gable") {
      wallPts = [[x0, y0], [x1, y0], [x1, ym], [x1, y1], [x0, y1], [x0, ym], [x0, y0]];
      wallH = [v.wall, v.wall, v.top, v.wall, v.wall, v.top, v.wall];
      const o = 1.2, drop = (o * (v.top - v.wall)) / (ym - y0);
      roofs.push([[x0 - o, y0 - o, v.wall - drop], [x1 + o, y0 - o, v.wall - drop], [x1 + o, ym, v.top], [x0 - o, ym, v.top]]);
      roofs.push([[x0 - o, y1 + o, v.wall - drop], [x1 + o, y1 + o, v.wall - drop], [x1 + o, ym, v.top], [x0 - o, ym, v.top]]);
    } else if (v.roof === "shed") {
      wallPts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
      wallH = [v.wall, v.wall, v.top, v.top, v.wall];
      const o = 1.2, k = (v.top - v.wall) / (y1 - y0);
      roofs.push([[x0 - o, y0 - o, v.wall - k * o], [x1 + o, y0 - o, v.wall - k * o], [x1 + o, y1 + o, v.top + k * o], [x0 - o, y1 + o, v.top + k * o]]);
    } else {
      wallPts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
      wallH = wallPts.map(() => v.top);
      roofs.push([[x0, y0, v.top + 0.3], [x1, y0, v.top + 0.3], [x1, y1, v.top + 0.3], [x0, y1, v.top + 0.3]]);
    }
    const wp = tf(wallPts);
    add({ wall: { positions: wp.map((p) => ll(p, lift)), minimumHeights: wp.map(() => S.base + lift * M), maximumHeights: wallH.map((h) => S.base + h * M), material: wallC, outline: true, outlineColor: wallC.darken(0.35, new C.Color()) } });
    for (const r of roofs) {
      const pts = tf(r.map(([x, y]) => [x, y]));
      add({ polygon: { hierarchy: new C.PolygonHierarchy(pts.map((p, i) => ll(p, r[i][2]))), perPositionHeight: true, material: roofC, closeTop: true, closeBottom: true } });
    }
    // a few windows: dark panels on the two long walls
    const nWin = Math.max(1, Math.floor((x1 - x0) / 9));
    for (const side of [y0 - 0.05, y1 + 0.05]) {
      for (let i = 0; i < nWin; i++) {
        const cx = x0 + ((i + 0.5) * (x1 - x0)) / nWin;
        const w = Math.min(4, (x1 - x0) / nWin - 2);
        const seg = tf([[cx - w / 2, side], [cx + w / 2, side]]);
        const stories = v.wall > 13 ? 2 : 1;
        for (let s = 0; s < stories; s++) {
          const z0 = 3 + s * 9.5, z1 = Math.min(z0 + 4.2, (v.roof === "shed" && side < ym ? v.wall : v.wall) - 0.8);
          if (z1 <= z0 + 1) continue;
          add({ wall: { positions: seg.map((p) => ll(p)), minimumHeights: seg.map(() => S.base + z0 * M), maximumHeights: seg.map(() => S.base + z1 * M), material: C.Color.fromCssColorString("#26323b").withAlpha(0.9) } });
        }
      }
    }
  }
  // Google mode: cut the photo mesh (trees, sheds, uneven ground) away over the yard and under the cottage, so
  // the model is visible; existing houses stay. The tree check still reports the canopy that is there.
  if (tileset && C.ClippingPolygonCollection) {
    const xs = d.footprint.map((p) => p[0]), ys = d.footprint.map((p) => p[1]);
    const m = 2.5;
    const hole = tf([[Math.min(...xs) - m, Math.min(...ys) - m], [Math.max(...xs) + m, Math.min(...ys) - m], [Math.max(...xs) + m, Math.max(...ys) + m], [Math.min(...xs) - m, Math.max(...ys) + m]]);
    const rings = [hole, ...(S.yard || [])];
    try {
      tileset.clippingPolygons = new C.ClippingPolygonCollection({ polygons: rings.map((r) => new C.ClippingPolygon({ positions: lls(r) })) });
    } catch (e) { console.warn("clipping failed", e); }
    add({ polygon: { hierarchy: new C.PolygonHierarchy(lls(hole)), height: S.base - 0.01, material: C.Color.fromCssColorString("#8a9a72") } });
  }
  // footprint outline on the ground: green if it passes setbacks and separation, red if not
  const ok = status !== "fail";
  const fp = tf(d.footprint);
  add({ polyline: { positions: lls([...fp, fp[0]], 0.15), width: 3, material: C.Color.fromCssColorString(ok ? "#2ecc71" : "#ff3b30"), clampToGround: false } });
  render();
}

// ---------- designs & checks ----------
function rankDesigns() {
  S.results = {};
  for (const d of DESIGNS) {
    const p = autoPlace(S.lot, d);
    const r = check(S.lot, d, p);
    S.results[d.id] = { place: p, ...r, sum: summarize(r.items) };
  }
  renderDesigns();
}
function worst(sum) { return sum.fail ? "fail" : sum.warn ? "warn" : "pass"; }
// Rules that decide whether a design fits at all (the rest are things to check or fix).
const HARD = ["setbacks", "separation", "coverage", "far", "size", "density", "zone"];
const hardFails = (r) => r.items.filter((i) => HARD.includes(i.id) && i.status === "fail");
// Default design for a lot: the largest one that fits. If none fits, the one closest to fitting.
function bestDesign() {
  const bySize = DESIGNS.slice().sort((a, b) => b.sf - a.sf);
  const fit = bySize.find((d) => !hardFails(S.results[d.id]).length);
  const pick = fit || bySize.slice().sort((a, b) => hardFails(S.results[a.id]).length - hardFails(S.results[b.id]).length || a.sf - b.sf)[0];
  S.autoPick = pick.id;
  S.noneFit = !fit;
  S.tooBig = fit ? bySize.filter((d) => d.sf > fit.sf).map((d) => hardFails(S.results[d.id]).map((i) => i.id)) : [];
  return pick.id;
}
function renderDesigns() {
  const box = $("designs");
  box.innerHTML = "";
  for (const d of DESIGNS) {
    const el = document.createElement("div");
    el.className = "card" + (d.id === S.design.id ? " on" : "");
    el.innerHTML = `<div class="nm">${d.name}</div><div class="mt">${d.sf.toLocaleString()} sf · ${d.beds ? d.beds + " bed" : "studio"} · ${d.stories} story</div><div class="mt">${d.designer}</div>`;
    el.addEventListener("click", () => choose(d.id, true));
    box.appendChild(el);
  }
}

function choose(id, auto) {
  S.design = byId(id);
  if (auto || !S.place) S.place = { ...(S.results[id]?.place || autoPlace(S.lot, S.design)) };
  renderDesigns();
  recheck(true);
}

let slopeTimer = null;
function recheck(slope) {
  const r = check(S.lot, S.design, S.place);
  const sum = summarize(r.items);
  const setOk = !r.items.some((i) => (i.id === "setbacks" || i.id === "separation") && i.status === "fail");
  drawCottage(setOk ? "ok" : "fail");
  renderChecks(r, sum);
  if (slope) { clearTimeout(slopeTimer); slopeTimer = setTimeout(sampleSlope, 500); }
}

async function sampleSlope() {
  if (!S.lot) return;
  const fp = G.transform(S.design.footprint, S.place.x, S.place.y, S.place.ang);
  const pts = fp.map((p) => S.lot.proj.inv(p));
  const key = JSON.stringify(pts.map((p) => p.map((v) => v.toFixed(6))));
  S._slopeKey = key;
  const els = await elevations(pts);
  if (S._slopeKey !== key) return;
  const ok = els.filter((v) => v != null);
  if (ok.length < 3) return;
  S.place.slopeFt = Math.max(...ok) - Math.min(...ok);
  recheck(false);
}

function renderChecks(r, sum) {
  const v = $("verdict");
  const w = worst(sum);
  const fits = !hardFails(r).length;
  const big = w === "pass" ? `The ${S.design.name} fits.` : fits ? `The ${S.design.name} fits, with ${sum.warn} thing${sum.warn > 1 ? "s" : ""} to check.` : `The ${S.design.name} doesn't fit here yet.`;
  const small = w === "fail" ? `${sum.fail} rule${sum.fail > 1 ? "s" : ""} not met · ${sum.warn} to check · ${sum.pass} met` : `${sum.pass} rules met · ${sum.warn} to check`;
  const rs = r.fastLane.reasons, est = r.fastLane.estimate;
  const list = (a) => a.length > 1 ? a.slice(0, -1).join(", ") + " and " + a[a.length - 1] : a[0] || "";
  let lane = `<b>Permit time: about ${est.med} days.</b> `;
  if (est.kind === "quick") lane += `Ready-made designs on lots like this got their permits in ${est.lo} to ${est.hi} days (the middle half of ${est.n} permits, 2022–24).`;
  else lane += `This lot needs the city's full review, because ${list(rs) || "this design isn't pre-approved"}. Similar permits took ${est.lo} to ${est.hi} days (middle half, 2022–24)${r.fastLane.shoreline ? ", plus a shoreline review" : ""}; on a simpler lot this design would take about 55.`;
  if (!fits) lane = `Once it fits: ${lane.replace(/^<b>Permit time: /, "<b>")}`;
  v.className = w === "pass" ? "pass" : fits ? "warn" : "fail";
  let larger = "";
  if (S.design.id === S.autoPick && S.noneFit) larger = `<div class="small">None of the seven ready-made designs fits as placed; this is the closest. Try dragging or rotating it.</div>`;
  else if (S.design.id === S.autoPick && S.tooBig?.length) {
    const label = { coverage: "lot coverage", far: "floor area", setbacks: "setbacks", separation: "space from existing buildings", size: "ADU size", density: "unit count", zone: "zone" };
    const n = {};
    for (const ids of S.tooBig) for (const id of ids) n[id] = (n[id] || 0) + 1;
    const why = Object.entries(n).sort((a, b) => b[1] - a[1]).map(([id, k]) => `${label[id] || id}${S.tooBig.length > 1 ? (k === S.tooBig.length ? " (all)" : ` (${k})`) : ""}`);
    larger = `<div class="small">Largest design that fits. ${S.tooBig.length === 1 ? "The bigger one is" : `The ${S.tooBig.length} bigger ones are`} over the limit on ${why.join(", ")}.</div>`;
  }
  v.innerHTML = `<div class="big">${big}</div><div class="small">${small}</div>${larger}<div class="lane">${lane}</div>`;
  v.style.display = "block";
  const icon = { pass: "✓", warn: "!", fail: "✕", info: "i" };
  let html = "", grp = "";
  for (const it of r.items) {
    if (it.group !== grp) { grp = it.group; html += `<div class="grp">${grp}</div>`; }
    html += `<div class="item"><div class="ic ${it.status}">${icon[it.status]}</div><div><div class="t">${it.title}</div><div class="d">${it.detail}</div>${it.cite ? `<div class="c">${it.cite}</div>` : ""}</div></div>`;
  }
  const d = S.design;
  html += `<div class="grp">About this design</div><div class="item"><div class="ic info">i</div><div><div class="t">${d.name} by ${d.designer}</div><div class="d">${d.note} License fee ${d.fee}. Plan drawings are the designer's; contact them to use the plan.</div><div class="c"><a href="${d.page}" target="_blank" rel="noopener">ADUniverse design page</a></div></div></div>`;
  $("checks").innerHTML = html;
}

// ---------- interaction ----------
$("rotL").onclick = () => rotate(15);
$("rotR").onclick = () => rotate(-15);
$("auto").onclick = () => { if (S.lot) { S.place = autoPlace(S.lot, S.design); recheck(true); } };
$("view").onclick = () => flyHome();
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || !S.lot) return;
  if (e.key === "q" || e.key === "Q") rotate(15);
  if (e.key === "e" || e.key === "E") rotate(-15);
});
function rotate(deg) { if (!S.lot) return; S.place.ang += (deg * Math.PI) / 180; recheck(true); }

function groundPoint(screen) {
  const ray = viewer.camera.getPickRay(screen);
  if (!ray) return null;
  const c = G.centroid(S.lot.ring);
  const center = ll(c);
  const normal = C.Ellipsoid.WGS84.geodeticSurfaceNormal(center, new C.Cartesian3());
  const plane = C.Plane.fromPointNormal(center, normal);
  const hit = C.IntersectionTests.rayPlane(ray, plane);
  if (!hit) return null;
  const carto = C.Cartographic.fromCartesian(hit);
  return S.lot.proj.fwd([C.Math.toDegrees(carto.longitude), C.Math.toDegrees(carto.latitude)]);
}

const handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
let dragOff = null, raf = null;
handler.setInputAction((ev) => {
  if (!S.lot) return;
  const picked = viewer.scene.drillPick(ev.position, 5).find((p) => p.id && p.id.isCottage);
  if (!picked) return;
  const g = groundPoint(ev.position);
  if (!g) return;
  dragOff = [S.place.x - g[0], S.place.y - g[1]];
  S.dragging = true;
  viewer.scene.screenSpaceCameraController.enableInputs = false;
  viewer.canvas.style.cursor = "grabbing";
}, C.ScreenSpaceEventType.LEFT_DOWN);
handler.setInputAction((ev) => {
  if (!S.lot) return;
  if (!S.dragging) {
    const over = viewer.scene.pick(ev.endPosition);
    viewer.canvas.style.cursor = over && over.id && over.id.isCottage ? "grab" : "";
    return;
  }
  const g = groundPoint(ev.endPosition);
  if (!g) return;
  S.place.x = g[0] + dragOff[0];
  S.place.y = g[1] + dragOff[1];
  if (!raf) raf = requestAnimationFrame(() => { raf = null; recheck(false); });
}, C.ScreenSpaceEventType.MOUSE_MOVE);
handler.setInputAction(() => {
  if (!S.dragging) return;
  S.dragging = false;
  viewer.scene.screenSpaceCameraController.enableInputs = true;
  viewer.canvas.style.cursor = "";
  recheck(true);
}, C.ScreenSpaceEventType.LEFT_UP);

// Pick a viewing direction whose sight line to the cottage is least blocked by trees (city canopy heights) and
// buildings outside the cut-away yard. Prefers the default street-side view.
function clearHeading(c, h0, pitchDeg) {
  const L = S.lot, tan = Math.tan(C.Math.toRadians(pitchDeg));
  const blockers = [
    // photo-mesh crowns run wider and taller than the 2021 canopy map: pad both
    ...L.trees.map((t) => {
      const c0 = G.centroid(t.ring), r = Math.sqrt(G.ringArea(t.ring) / Math.PI) || 1, k = (r + 6) / r;
      return { ring: t.ring.map((p) => [c0[0] + (p[0] - c0[0]) * k, c0[1] + (p[1] - c0[1]) * k]), h: (t.height || 30) * 1.25 + 5 };
    }),
    ...L.buildings.map((b) => ({ ring: b.ring, h: 28 })),
    ...(L.neighbors || []).map((b) => ({ ring: b.ring, h: 28 })),
  ];
  let best = null;
  for (const k of [0, -1, 1, -2, 2, -3, 3, 4, -4, 6]) {
    const h = h0 + C.Math.toRadians(k * 30);
    const fwd = [Math.sin(h), Math.cos(h)];
    let blocked = 0;
    for (let d = 4; d <= 160; d += 3) {
      const p = [c[0] - fwd[0] * d, c[1] - fwd[1] * d], z = 8 + d * tan;
      const inYard = G.pointInRing(p, L.ring) && !L.buildings.some((b) => G.pointInRing(p, b.ring));
      if (inYard) continue;
      if (blockers.some((b) => b.h > z && G.pointInRing(p, b.ring))) blocked++;
    }
    const cost = blocked + Math.abs(k) * 0.6;
    if (!best || cost < best.cost) best = { h, cost };
  }
  return best.h;
}

// Google mode: test sight lines against the real 3D mesh. For each candidate heading, cast a ray from where the
// camera would be to the cottage's middle and top; take the first heading (nearest the default) with a clear view.
async function pickHeading() {
  S.viewHeading = null;
  if (mode !== "google" || !S.place || !viewer.scene.pickFromRayMostDetailed) return;
  const L = S.lot, n = L.front ? L.front.nOut : [0, -1];
  const h0 = Math.atan2(-n[0], -n[1]) + C.Math.toRadians(25);
  const pitch = C.Math.toRadians(70), range = 70; // meters: roughly where flyHome puts the camera
  const exclude = [...S.cottage, ...S.lotEnts];
  const test = async (h, zFt) => {
    const T = ll([S.place.x, S.place.y], zFt);
    const enu = C.Transforms.eastNorthUpToFixedFrame(T);
    const local = new C.Cartesian3(-Math.sin(h) * Math.cos(pitch) * range, -Math.cos(h) * Math.cos(pitch) * range, Math.sin(pitch) * range);
    const cam = C.Matrix4.multiplyByPoint(enu, local, new C.Cartesian3());
    const dir = C.Cartesian3.normalize(C.Cartesian3.subtract(T, cam, new C.Cartesian3()), new C.Cartesian3());
    const hit = await viewer.scene.pickFromRayMostDetailed(new C.Ray(cam, dir), exclude);
    return !hit || !hit.position || C.Cartesian3.distance(cam, hit.position) > range - 3;
  };
  try {
    for (const k of [0, -1, 1, -2, 2, -3, 3, 6, 4, -4]) {
      const h = h0 + C.Math.toRadians(k * 30);
      const ok = await Promise.race([Promise.all([test(h, 4), test(h, 12)]), new Promise((r) => setTimeout(() => r(null), 2500))]);
      if (ok === null) return; // too slow: keep the default view
      if (ok.every(Boolean)) { S.viewHeading = h; return; }
    }
  } catch (e) { console.warn("view test failed", e); }
}

function flyHome() {
  if (!S.lot) return;
  const L = S.lot;
  const lc = G.centroid(L.ring);
  const span = Math.max(...L.ring.map((p) => Math.hypot(p[0] - lc[0], p[1] - lc[1])));
  // aim between the lot center and the cottage, looking from the street side at an angle so the house doesn't hide it
  const c = S.place ? [(lc[0] + 3 * S.place.x) / 4, (lc[1] + 3 * S.place.y) / 4] : lc;
  const n = L.front ? L.front.nOut : [0, -1];
  let heading = Math.atan2(-n[0], -n[1]) + C.Math.toRadians(25); // camera faces front-to-rear, turned 25 degrees
  if (mode === "google" && S.place) heading = S.viewHeading ?? clearHeading([S.place.x, S.place.y], heading, 70);
  // Google mode shows real trees and neighbors, so look from higher and steeper to see over them.
  const range = Math.max(mode === "google" ? 210 : 150, span * (mode === "google" ? 3 : 2.6)) * M;
  const pitch = C.Math.toRadians(mode === "google" ? -70 : -50);
  // The panel covers the left of the screen on wide layouts: aim left of the lot so it lands in the open part.
  const w = viewer.canvas.clientWidth;
  const frac = w > 760 ? Math.min(0.5, 420 / w) : 0;
  const shiftFt = (frac * 0.6 * range) / M;
  const left = [-Math.cos(heading), Math.sin(heading)];
  // On narrow screens the panel covers the bottom half: aim behind the camera's line so the lot sits higher.
  const back = w <= 760 ? (0.45 * range) / M : 0;
  const fwd = [Math.sin(heading), Math.cos(heading)];
  const target = ll([c[0] + left[0] * shiftFt - fwd[0] * back, c[1] + left[1] * shiftFt - fwd[1] * back], 8);
  viewer.camera.flyToBoundingSphere(new C.BoundingSphere(target, 1), { offset: new C.HeadingPitchRange(heading, pitch, range), duration: 1.6 });
}

window.__app = { S, viewer, go }; // for testing
const q = new URLSearchParams(location.search).get("a");
if (q) { $("addr").value = q; go(q); }
