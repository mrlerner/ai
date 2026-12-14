// Seattle's seven pre-approved backyard cottage designs (ADUniverse gallery, Dec 2026).
// Dimensions read from each designer's submission drawings on seattle.gov (DADU_Submission###.pdf).
// x runs along the length, y along the depth, origin at the footprint's center, feet.
// volumes: boxes with a roof. roof: gable (ridge along x), shed (high side at +y), flat.

const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

export const DESIGNS = [
  {
    id: "haas-studio", name: "Urban Cottage (studio)", designer: "HAAS Building", sf: 288, gfa: 288, beds: 0, baths: 1, stories: 1,
    footprint: box(-12, -6, 12, 6), roof: "gable", height: 15.4,
    volumes: [{ ring: box(-12, -6, 12, 6), wall: 10.6, roof: "gable", top: 15.4 }],
    color: "#efe2c8", trim: "#6b5a46", fee: "$1,250 incl. engineering", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/urban-cottage", pdf: "DADU_Submission076.pdf",
    note: "Kit of parts; adds 1- and 2-bedroom modules (432 and 576 sf).", preapproved: true,
  },
  {
    id: "cedar", name: "Cedar Cottage", designer: "CAST Architecture", sf: 467, gfa: 467, beds: 1, baths: 1, stories: 1,
    // 32'-3" x 19'-8.5" under one monoslope roof; bedroom wing full depth, great room plus covered patio
    footprint: box(-16.1, -9.85, 16.1, 9.85), roof: "shed", height: 13.8,
    volumes: [
      { ring: box(-16.1, -9.85, -2.3, 9.85), wall: 11, roof: "shed", top: 13.8 },
      { ring: box(-2.3, -0.5, 16.1, 9.85), wall: 11, roof: "shed", top: 13.8 },
      { ring: box(-2.3, -9.85, 16.1, -0.5), wall: 11, roof: "shed", top: 13.8, open: true },
    ],
    color: "#d9a46c", trim: "#55595e", fee: "$1,000", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/cast-arch", pdf: "DADU_Submission012.pdf",
    note: "One level, flush thresholds; optional second bedroom.", preapproved: true,
  },
  {
    id: "artisans", name: "Seattle DADU", designer: "Artisans Group", sf: 600, gfa: 600, beds: 1, baths: 1, stories: 1,
    footprint: box(-15, -10, 15, 10), roof: "gable", height: 19,
    volumes: [{ ring: box(-15, -10, 15, 10), wall: 9, roof: "gable", top: 19 }],
    color: "#f6f3ec", trim: "#5c636b", fee: "$1,000", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/artisans-group", pdf: "DADU_Submission095.pdf",
    note: "Accessible one-bedroom, 12:12 gable.", preapproved: true,
  },
  {
    id: "willow", name: "Willow Creek DADU", designer: "Shape Architecture", sf: 624, gfa: 624, beds: 1, baths: 1, stories: 2,
    // 24' x 26' garage plus a 6' stair and storage strip; living space above, 1:12 shed roof
    footprint: box(-15, -13, 15, 13), roof: "shed", height: 19.3,
    volumes: [
      { ring: box(-9, -13, 15, 13), wall: 17.1, roof: "shed", top: 19.3 },
      { ring: box(-15, -13, -9, 13), wall: 9, roof: "flat", top: 9, open: true },
    ],
    color: "#e3dccd", trim: "#7a5a43", fee: "$750", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/shape-arch", pdf: "DADU_Submission156.pdf",
    note: "One-bedroom over a garage.", preapproved: true,
  },
  {
    id: "moa", name: "MOA Family ADU 16x26", designer: "Mobile Office Architects", sf: 850, gfa: 850, beds: 2, baths: 1, stories: 2,
    // 24' x 16' two-story gable plus a 4' one-story wing with a green roof
    footprint: [[-12, -8], [12, -8], [12, 8], [-12, 8], [-12, 2], [-16, 2], [-16, -6], [-12, -6]], roof: "gable", height: 21.5,
    volumes: [
      { ring: box(-12, -8, 12, 8), wall: 15.4, roof: "gable", top: 21.5 },
      { ring: box(-16, -6, -12, 2), wall: 8, roof: "flat", top: 8 },
    ],
    color: "#c08a55", trim: "#4d5156", fee: "$1,000", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/mo-arch", pdf: "DADU_Submission115.pdf",
    note: "Two bedrooms upstairs; small footprint for tight lots.", preapproved: true,
  },
  {
    id: "family", name: "The Family", designer: "Ahouse Studio", sf: 964, gfa: 964, beds: 3, baths: 2, stories: 2,
    footprint: box(-15, -8.83, 15, 8.83), roof: "gable", height: 22.6,
    volumes: [{ ring: box(-15, -8.83, 15, 8.83), wall: 14.33, roof: "gable", top: 22.6 }],
    color: "#7f93a3", trim: "#4a4f55", fee: "$1,000", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/ahouse-studio", pdf: "DADU_Submission054.pdf",
    note: "808–964 sf, up to three bedrooms; fits lots from 30 ft wide.", preapproved: true,
  },
  {
    id: "schooner", name: "Schooner", designer: "Fivedot Architects", sf: 1000, gfa: 1000, beds: 2, baths: 2, stories: 2,
    footprint: box(-17, -8, 17, 8), roof: "gable", height: 27,
    volumes: [{ ring: box(-17, -8, 17, 8), wall: 17.5, roof: "gable", top: 27 }],
    color: "#c3d4c9", trim: "#4f5a54", fee: "$1,000", page: "https://aduniverse-seattlecitygis.hub.arcgis.com/pages/fivedot-arch", pdf: "DADU_Submission033.pdf",
    note: "Family-size two-bedroom at the 1,000 sf cap.", preapproved: true,
  },
];

export const byId = (id) => DESIGNS.find((d) => d.id === id);
