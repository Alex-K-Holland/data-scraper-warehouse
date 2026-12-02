// County geometry: us-atlas counties-10m TopoJSON (2017 Census boundaries), bundled as a hashed
// asset (served from site/, no CDN), projected with d3-geo's geoAlbersUsa (AK and HI as insets;
// PR, VI, GU, AS and MP are not part of this projection and are listed in tables instead).
import { geoAlbersUsa, geoPath, type GeoPermissibleObjects } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, MultiLineString } from "geojson";
import { feature, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import countiesUrl from "us-atlas/counties-10m.json?url";

export type CountyFeature = Feature<Geometry, { name: string }> & { id: string };

export interface Geo {
  counties: CountyFeature[];
  states: MultiLineString;
  nation: MultiLineString;
  byFips: Map<string, CountyFeature>;
}

let geoP: Promise<Geo> | null = null;

/** Load and decode the county topology once per session. */
export function loadGeo(): Promise<Geo> {
  geoP ??= fetch(countiesUrl)
    .then((r) => {
      if (!r.ok) throw new Error(`county boundaries: HTTP ${r.status}`);
      return r.json() as Promise<Topology>;
    })
    .then(decodeGeo);
  geoP.catch(() => (geoP = null));
  return geoP;
}

export function decodeGeo(topo: Topology): Geo {
  const objs = topo.objects as Record<string, GeometryCollection>;
  const fc = feature(topo, objs.counties!) as unknown as FeatureCollection<Geometry, { name: string }>;
  const counties = fc.features.map((f) => ({ ...f, id: String(f.id).padStart(5, "0") })) as CountyFeature[];
  return {
    counties,
    states: mesh(topo, objs.states!, (a, b) => a !== b) as MultiLineString,
    nation: mesh(topo, objs.nation!) as MultiLineString,
    byFips: new Map(counties.map((c) => [c.id, c])),
  };
}

/** USPS code -> state FIPS, for the 50 states + DC (the projection's coverage). */
export const STATE_FIPS: Record<string, string> = {
  AL: "01", AK: "02", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10", DC: "11", FL: "12",
  GA: "13", HI: "15", ID: "16", IL: "17", IN: "18", IA: "19", KS: "20", KY: "21", LA: "22", ME: "23",
  MD: "24", MA: "25", MI: "26", MN: "27", MS: "28", MO: "29", MT: "30", NE: "31", NV: "32", NH: "33",
  NJ: "34", NM: "35", NY: "36", NC: "37", ND: "38", OH: "39", OK: "40", OR: "41", PA: "42", RI: "44",
  SC: "45", SD: "46", TN: "47", TX: "48", UT: "49", VT: "50", VA: "51", WA: "53", WV: "54", WI: "55",
  WY: "56",
};

export interface Projected {
  width: number;
  height: number;
  /** Drawn counties only (those the projection places), with screen-space paths. */
  items: { fips: string; path: Path2D; bbox: [number, number, number, number]; c: [number, number] }[];
  states: Path2D | null;
  outline: Path2D | null;
}

/**
 * Project the counties to a width × (auto) height box. `only` restricts the drawn counties (and
 * the fit) to a set of state FIPS prefixes, e.g. a declaration's state(s).
 */
export function project(geo: Geo, width: number, only?: Set<string>): Projected {
  const sel = only ? geo.counties.filter((c) => only.has(c.id.slice(0, 2))) : geo.counties;
  const proj = geoAlbersUsa();
  const fitTo: GeoPermissibleObjects = only
    ? { type: "FeatureCollection", features: sel.filter((c) => projectable(proj, c)) }
    : geo.nation;
  const ratio = only ? fitRatio(proj, fitTo) : 0.62;
  const height = Math.round(width * ratio);
  proj.fitExtent([[4, 4], [width - 4, height - 4]], fitTo);
  const pathGen = geoPath(proj);
  const items: Projected["items"] = [];
  for (const c of sel) {
    const d = pathGen(c);
    if (!d) continue;
    const [[x0, y0], [x1, y1]] = pathGen.bounds(c);
    if (!Number.isFinite(x0)) continue;
    const ctr = pathGen.centroid(c);
    items.push({ fips: c.id, path: new Path2D(d), bbox: [x0, y0, x1, y1], c: [ctr[0], ctr[1]] });
  }
  const st = only ? null : pathGen(geo.states);
  const out = only ? null : pathGen(geo.nation);
  return { width, height, items, states: st ? new Path2D(st) : null, outline: out ? new Path2D(out) : null };
}

function projectable(proj: ReturnType<typeof geoAlbersUsa>, c: CountyFeature): boolean {
  const [x, y] = geoPath(proj).centroid(c);
  return Number.isFinite(x) && Number.isFinite(y);
}

/** Height/width of the fitted object, clamped so a tall state doesn't make a giant canvas. */
function fitRatio(proj: ReturnType<typeof geoAlbersUsa>, obj: GeoPermissibleObjects): number {
  proj.fitSize([1000, 1000], obj);
  const [[x0, y0], [x1, y1]] = geoPath(proj).bounds(obj);
  const r = (y1 - y0) / Math.max(1, x1 - x0);
  return Number.isFinite(r) ? Math.min(1.1, Math.max(0.45, r)) : 0.62;
}

/** Index of the hit county at (x, y), smallest bbox first so islands inside others win. */
export function hitTest(p: Projected, ctx: CanvasRenderingContext2D, x: number, y: number): string | null {
  let best: string | null = null;
  let bestArea = Infinity;
  for (const it of p.items) {
    const [x0, y0, x1, y1] = it.bbox;
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const area = (x1 - x0) * (y1 - y0);
    if (area < bestArea && ctx.isPointInPath(it.path, x, y)) {
      best = it.fips;
      bestArea = area;
    }
  }
  return best;
}

export type Dir = "left" | "right" | "up" | "down";

/**
 * Keyboard navigation: the nearest county centroid in a direction (within ±60° of it), with
 * distance penalized by how far off-axis it lies. Null if there is none.
 */
export function neighbor(
  centroids: { fips: string; c: [number, number] }[],
  from: string,
  dir: Dir,
): string | null {
  const src = centroids.find((x) => x.fips === from);
  if (!src) return null;
  const [ux, uy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir] as [number, number];
  let best: string | null = null;
  let bestScore = Infinity;
  for (const it of centroids) {
    if (it.fips === from) continue;
    const dx = it.c[0] - src.c[0];
    const dy = it.c[1] - src.c[1];
    const along = dx * ux + dy * uy;
    if (along <= 0) continue;
    const across = Math.abs(dx * uy - dy * ux);
    if (across > along * Math.tan(Math.PI / 3)) continue;
    const score = along + 2 * across;
    if (score < bestScore) {
      bestScore = score;
      best = it.fips;
    }
  }
  return best;
}
