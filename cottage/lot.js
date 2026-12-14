// Fetch everything public about one Seattle lot. Works in the browser and in Node 18+ (global fetch).

const SVC = "https://services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services";
const GEOCODER = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer";
// Seattle city limits, roughly, for biasing address suggestions
const SEATTLE_EXTENT = { xmin: -122.46, ymin: 47.48, xmax: -122.22, ymax: 47.74, spatialReference: { wkid: 4326 } };

export const ECA_LAYERS = [
  { key: "steep", name: "Steep slope", svc: "Environmentally_Critical_Areas_Steep_Slope", layer: 9 },
  { key: "slide", name: "Potential landslide", svc: "Environmentally_Critical_Areas_Potential_Slide_Areas", layer: 7 },
  { key: "known", name: "Known landslide", svc: "Environmentally_Critical_Areas_Known_Slides", layer: 1 },
  { key: "liq", name: "Liquefaction-prone", svc: "ECA_Liquefaction_Prone_Areas", layer: 5 },
  { key: "flood", name: "Flood-prone", svc: "ECA_Flood_Prone_Areas", layer: 0 },
  { key: "wet", name: "Wetland", svc: "Environmentally_Critical_Areas_Wetlands", layer: 10 },
  { key: "rip", name: "Riparian corridor", svc: "Environmentally_Critical_Areas_Riparian_Corridors", layer: 8 },
  { key: "peat", name: "Peat settlement", svc: "ECA_Peat_Settlement_Prone_Areas", layer: 6 },
  { key: "hab", name: "Fish & wildlife habitat", svc: "ECA_Fish_and_Wildlife_Habitat_Conservation_Area", layer: 11 },
  { key: "fill", name: "Historical landfill", svc: "ECA_Landfills_Historical", layer: 4 },
];

async function getJSON(url, params, tries = 3) {
  const body = new URLSearchParams({ f: "json", ...params });
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message || "service error");
      return j;
    } catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise((res) => setTimeout(res, 400 * (i + 1)));
    }
  }
}

function query(svc, layer, geometry, geometryType, extra = {}) {
  return getJSON(`${SVC}/${svc}/FeatureServer/${layer}/query`, {
    geometry: JSON.stringify(geometry), geometryType, inSR: 4326, outSR: 4326,
    spatialRel: "esriSpatialRelIntersects", outFields: "*", returnGeometry: "true", ...extra,
  });
}

export async function suggest(text) {
  if (text.trim().length < 3) return [];
  const j = await getJSON(`${GEOCODER}/suggest`, {
    text, maxSuggestions: 6, category: "Address,Point Address,Street Address",
    searchExtent: JSON.stringify(SEATTLE_EXTENT), location: "-122.33,47.62",
  });
  return (j.suggestions || []).filter((s) => /Seattle/i.test(s.text));
}

export async function geocode(text, magicKey) {
  const p = { SingleLine: text, maxLocations: 1, outFields: "Match_addr,Addr_type,City,StAddr,StName,StType,StPreDir,StDir", searchExtent: JSON.stringify(SEATTLE_EXTENT) };
  if (magicKey) p.magicKey = magicKey;
  const j = await getJSON(`${GEOCODER}/findAddressCandidates`, p);
  const c = (j.candidates || [])[0];
  if (!c || c.score < 80) return null;
  return { label: c.address, lon: c.location.x, lat: c.location.y, attrs: c.attributes };
}

function bboxOf(ring, padDeg = 0) {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  return { xmin: Math.min(...xs) - padDeg, ymin: Math.min(...ys) - padDeg, xmax: Math.max(...xs) + padDeg, ymax: Math.max(...ys) + padDeg, spatialReference: { wkid: 4326 } };
}

const lines = (f) => (f.geometry?.paths || []);

// Returns raw lot data in lon/lat. Throws Error with .code for user-facing failures.
export async function fetchLot(lon, lat, onStep = () => {}) {
  const pt = { x: lon, y: lat, spatialReference: { wkid: 4326 } };
  onStep("Finding the parcel");
  const parcelJ = await query("PARCEL_GEO", 0, pt, "esriGeometryPoint");
  const pf = parcelJ.features?.[0];
  if (!pf) { const e = new Error("No Seattle tax parcel at this address."); e.code = "noparcel"; throw e; }
  // The city's parcel layer splits a lot where zoning or land use changes (e.g. lakefront water); gather every piece.
  let pieces = [{ rings: pf.geometry.rings, attrs: pf.attributes }];
  const pin = pf.attributes.PIN;
  if (pin && /^\w+$/.test(pin)) {
    const all = await getJSON(`${SVC}/PARCEL_GEO/FeatureServer/0/query`, { where: `PIN='${pin}'`, outFields: "*", returnGeometry: "true", outSR: 4326 });
    if (all.features?.length) pieces = all.features.map((f) => ({ rings: f.geometry.rings, attrs: f.attributes }));
  }
  const isWater = (a) => /water body/i.test(a.PRES_USE || "");
  const dry = pieces.filter((p) => !isWater(p.attrs));
  const main = dry.length ? dry : pieces;
  const ring = main.flatMap((p) => p.rings).reduce((a, b) => (b.length > a.length ? b : a));
  const parcelGeom = { rings: main.flatMap((p) => p.rings), spatialReference: { wkid: 4326 } };
  const pad = 0.0004; // about 100 ft

  onStep("Reading zoning, critical areas, buildings, trees and streets");
  const [rowJ, ftsaJ, zoneJ, bldJ, treeJ, streetJ, ...ecaJ] = await Promise.all([
    query("Legal_Right_of_Way", 0, bboxOf(ring, pad * 0.5), "esriGeometryEnvelope", { where: "L_FEA_SYM IN (2,3,4,9)", outFields: "L_FEA_SYM" }).catch(() => ({ features: null })),
    query("SDCI_Transit_Stop_Walksheds", 0, pt, "esriGeometryPoint", { where: "TRANSITSTOPTYPE IN ('Frequent','Major') AND DISTANCE=1320", returnCountOnly: "true", returnGeometry: "false" }).catch(() => ({ count: null })),
    query("Current_Land_Use_Zoning_Detail_2", 0, pt, "esriGeometryPoint", { returnGeometry: "false" }),
    query("Building_Outlines_2023", 0, bboxOf(ring, pad), "esriGeometryEnvelope", { outFields: "PIN,AREA" }),
    query("TreeCrowns_2021_Seattle", 0, bboxOf(ring, pad * 0.6), "esriGeometryEnvelope", { outFields: "Hgt_Q99,Radius,Type" }),
    query("Street_Network_Database_SND", 0, bboxOf(ring, pad * 1.5), "esriGeometryEnvelope", { outFields: "ORD_STNAME_CONCAT,SEGMENT_TYPE,ST_CODE" }),
    ...ECA_LAYERS.map((l) => query(l.svc, l.layer, parcelGeom, "esriGeometryPolygon", { returnCountOnly: "true", returnGeometry: "false" }).catch(() => ({ count: null }))),
  ]);
  const z = zoneJ.features?.[0]?.attributes || {};
  return {
    parcel: { ring, attrs: pf.attributes, pieces: main.map((p) => p.rings), waterPieces: pieces.filter((p) => isWater(p.attrs)).map((p) => p.rings), zonesOnLot: [...new Set(pieces.map((p) => p.attrs.ZONING))] },
    zoning: {
      zone: (z.ZONING || pf.attributes.ZONING || "").trim(), base: (z.BASE_ZONE || pf.attributes.BASE_ZONE || "").trim(),
      shoreline: (z.SHORELINE || "").trim(), historic: (z.HISTORIC || "").trim(), overlay: (z.OVERLAY || "").trim(),
      ordinance: z.ORDINANCE, desc: z.ZONING_DESC || pf.attributes.ZONING_DESC,
    },
    ftsa: ftsaJ.count == null ? null : ftsaJ.count > 0,
    eca: ECA_LAYERS.map((l, i) => ({ key: l.key, name: l.name, count: ecaJ[i].count })),
    buildings: (bldJ.features || []).map((f) => ({ ring: f.geometry.rings[0], pin: f.attributes.PIN, area: f.attributes.AREA })),
    trees: (treeJ.features || []).map((f) => ({ ring: f.geometry.rings[0], height: f.attributes.Hgt_Q99, radius: f.attributes.Radius, type: f.attributes.Type })),
    rows: rowJ.features ? rowJ.features.map((f) => ({ rings: f.geometry.rings, alley: f.attributes.L_FEA_SYM === 9 })) : null,
    streets: (streetJ.features || []).map((f) => ({ name: f.attributes.ORD_STNAME_CONCAT, alley: f.attributes.SEGMENT_TYPE === 5, type: f.attributes.SEGMENT_TYPE, paths: lines(f) })),
  };
}

// USGS 3DEP bare-earth elevation in feet (NAVD88) at lon/lat points.
export async function elevations(points) {
  return Promise.all(points.map(async ([lon, lat]) => {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(`https://epqs.nationalmap.gov/v1/json?x=${lon}&y=${lat}&units=Feet&wkid=4326&includeDate=false`);
        const j = await r.json();
        const v = Number(j.value);
        if (Number.isFinite(v) && v > -1000) return v;
      } catch (e) { /* retry */ }
      await new Promise((res) => setTimeout(res, 300 * (i + 1)));
    }
    return null;
  }));
}
