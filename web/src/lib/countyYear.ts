// County × year data for the map: metrics, the fixed color bins, rows for tables.
import { records } from "../data/table";
import type { Counties, CountyYear, CountyYearIndex } from "../data/types";
import { formatCount, formatUSDCompact } from "./format";

export type MetricKey = "lower" | "upper" | "dollars" | "claims";
export const METRICS: { key: MetricKey; label: string; unit: string; short: string }[] = [
  { key: "lower", label: "Claims outside, lower bound", unit: "claims", short: "Claims outside (lower)" },
  { key: "upper", label: "Claims outside, upper bound", unit: "claims", short: "Claims outside (upper)" },
  { key: "dollars", label: "Dollars outside, lower bound", unit: "US dollars (nominal)", short: "$ outside (lower)" },
  { key: "claims", label: "Total claims", unit: "claims", short: "Claims" },
];
export const DEFAULT_METRIC: MetricKey = "lower";
export const isMetric = (v: string | null): v is MetricKey => METRICS.some((m) => m.key === v);

/** County-years with fewer claims than this are greyed on the map. */
export const MIN_MAP_CLAIMS = 10;
/** First year on the slider; earlier loss years are sparse. */
export const FIRST_MAP_YEAR = 1978;
/** Loss years before this are less reliable (Methodology §6). */
export const RELIABLE_FROM = 1986;

export interface CountyYearRec {
  fips5: string;
  in_designation_gap: boolean;
  claims: number;
  matched: number;
  outside_state_declared: number;
  outside_undeclared: number;
  paid_total: number;
  paid_matched: number;
  paid_outside_state_declared: number;
  paid_outside_undeclared: number;
  flood_declarations: number;
}

export function countyYearRecords(cy: CountyYear): CountyYearRec[] {
  return records(cy) as CountyYearRec[];
}

export function metricValue(r: CountyYearRec, m: MetricKey): number {
  switch (m) {
    case "lower":
      return r.outside_undeclared;
    case "upper":
      return r.outside_state_declared + r.outside_undeclared;
    case "dollars":
      return r.paid_outside_undeclared;
    case "claims":
      return r.claims;
  }
}

/** Placed claims (the share denominator): matched + both outside statuses. */
export const placed = (r: CountyYearRec) =>
  r.matched + r.outside_state_declared + r.outside_undeclared;

/** Lower / upper outside shares in percent (null when nothing is placed). */
export function shares(r: CountyYearRec): { lower: number | null; upper: number | null } {
  const d = placed(r);
  if (d === 0) return { lower: null, upper: null };
  return {
    lower: (100 * r.outside_undeclared) / d,
    upper: (100 * (r.outside_state_declared + r.outside_undeclared)) / d,
  };
}

/**
 * The upper end of a metric over ALL county-years (from county_year/index.json), so one color
 * scale serves every year. The upper bound's index has no max of the sum; the sum of the two
 * maxima bounds it from above, which only matters for the top bin's label.
 */
export function metricMax(idx: CountyYearIndex, m: MetricKey): number {
  const x = idx.metrics;
  switch (m) {
    case "lower":
      return x.outside_undeclared.max;
    case "upper":
      return x.outside_state_declared.max + x.outside_undeclared.max;
    case "dollars":
      return x.paid_outside_undeclared.max;
    case "claims":
      return x.claims.max;
  }
}

export interface Bins {
  /** Lower edges of bins 1..n (bin 0 is exactly 0). Ascending powers of ten. */
  thresholds: number[];
  labels: string[];
}

/**
 * Log bins: 0 | 1–9 | 10–99 | … | 10^k+ (counts) or 0 | <$10k | … (dollars), with the top bin
 * starting at the largest power of ten ≤ max. Five colored bins at most, plus zero.
 */
export function makeBins(max: number, dollars: boolean): Bins {
  const top = Math.max(dollars ? 4 : 1, Math.floor(Math.log10(Math.max(1, max))));
  const lowest = dollars ? Math.max(4, top - 3) : Math.max(1, top - 3);
  // counts: 1, 10^lowest, …, 10^top ; dollars: 1, 10^lowest, …
  const t = [1];
  for (let e = lowest; e <= top; e++) t.push(10 ** e);
  const fmt = (v: number) => (dollars ? formatUSDShort(v) : formatCount(v));
  const labels = ["0"];
  for (let i = 0; i < t.length; i++) {
    const lo = t[i]!;
    const hi = t[i + 1];
    labels.push(
      hi === undefined ? `${fmt(lo)}+` : dollars ? `${fmt(lo)}–${fmt(hi)}` : `${fmt(lo)}–${fmt(hi - 1)}`,
    );
  }
  if (dollars) labels[1] = `under ${fmt(t[1] ?? 1)}`;
  return { thresholds: t, labels };
}

/** Bin index: 0 for 0, 1.. for the thresholds. */
export function binOf(v: number, b: Bins): number {
  if (!(v > 0)) return 0;
  let i = 0;
  while (i < b.thresholds.length && v >= b.thresholds[i]!) i++;
  return i;
}

export function formatUSDShort(v: number): string {
  if (v >= 1e9) return `$${trim(v / 1e9)}B`;
  if (v >= 1e6) return `$${trim(v / 1e6)}M`;
  if (v >= 1e3) return `$${trim(v / 1e3)}k`;
  return `$${Math.round(v)}`;
}
const trim = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1).replace(/\.0$/, ""));

export function formatMetric(v: number, m: MetricKey): string {
  return m === "dollars" ? formatUSDCompact(v) : formatCount(v);
}

/** Map fill class of one county-year. */
export type Fill = { kind: "none" } | { kind: "few" } | { kind: "bin"; bin: number };
export function fillOf(r: CountyYearRec | undefined, m: MetricKey, b: Bins): Fill {
  if (!r || r.claims === 0) return { kind: "none" };
  if (r.claims < MIN_MAP_CLAIMS) return { kind: "few" };
  return { kind: "bin", bin: binOf(metricValue(r, m), b) };
}

/** Top n county-years by the metric (ties: more claims, then fips). */
export function topCounties(rows: CountyYearRec[], m: MetricKey, n = 20): CountyYearRec[] {
  return rows
    .filter((r) => metricValue(r, m) > 0)
    .sort((a, b) => metricValue(b, m) - metricValue(a, m) || b.claims - a.claims || a.fips5.localeCompare(b.fips5))
    .slice(0, n);
}

/**
 * FEMA's designated-area names carry the area type in parentheses, sometimes with notes:
 * "Ocean (County)" -> "Ocean County", "Orleans (Parish)" -> "Orleans Parish",
 * "Fairfield (County)(in PMSA 1160,1930)" -> "Fairfield County",
 * "Guam (County-equivalent)" -> "Guam". Names without parentheses are kept.
 */
export function cleanCountyName(raw: string): string {
  const m = /^(.*?)\s*\(([^)]*)\)/.exec(raw);
  if (!m) return raw.trim();
  const base = m[1]!.trim();
  const kind = m[2]!.trim();
  if (!base) return raw.trim();
  if (/\d/.test(kind) || /equivalent/i.test(kind) || kind.length > 24) return base;
  return base.toLowerCase().endsWith(kind.toLowerCase()) ? base : `${base} ${kind}`;
}

export function countyLabel(c: Counties, fips: string): { name: string; state: string } {
  const v = c.counties[fips];
  return v ? { name: cleanCountyName(v[0]), state: v[1] } : { name: `County ${fips}`, state: "" };
}

/** "$1.2 million–$3.4 million", or one value when both ends are equal. */
export function formatUSDRange(lo: number, hi: number): string {
  return lo === hi ? formatUSDCompact(lo) : `${formatUSDCompact(lo)}–${formatUSDCompact(hi)}`;
}

/** Count range "37–294", or one value when equal. */
export function formatCountRange(lo: number, hi: number): string {
  return lo === hi ? formatCount(lo) : `${formatCount(lo)}–${formatCount(hi)}`;
}

/**
 * Slider years: FIRST_MAP_YEAR..latest year in the index. The default is the latest complete
 * year: the latest year in the data is still receiving claims (the open period, "to date").
 */
export function mapYears(idx: CountyYearIndex): { min: number; max: number; dflt: number; available: Set<number> } {
  const ys = idx.years.map((y) => y.year);
  const max = Math.max(FIRST_MAP_YEAR, ...ys);
  return { min: FIRST_MAP_YEAR, max, dflt: Math.max(FIRST_MAP_YEAR, max - 1), available: new Set(ys) };
}

/** Parse ?year= within range, else the default. */
export function parseYear(v: string | null, min: number, max: number, dflt: number): number {
  const y = Number(v);
  return v && Number.isInteger(y) && y >= min && y <= max ? y : dflt;
}

export const isFips = (v: string | null): v is string => !!v && /^\d{5}$/.test(v);
