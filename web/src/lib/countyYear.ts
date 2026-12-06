// County × year data for the map: metrics, the fixed color bins, rows for tables.
import { records } from "../data/table";
import type { Counties, CountyPeriod, CountyPeriodIndex, CountyYear } from "../data/types";
import { formatCount, formatUSDCompact, formatYearRange, normalizePeriod } from "./format";
import { stateName } from "./states";
export { formatCountRange, formatUSDRange } from "./format";

export type MetricKey = "lower" | "upper" | "claims" | "dollars";
export interface MetricDef {
  key: MetricKey;
  label: string;
  unit: string;
  short: string;
  /** Share metrics: percent of the county-year's placed claims, fixed 0–100% scale. */
  share: boolean;
}
export const METRICS: MetricDef[] = [
  { key: "lower", label: "Share outside, lower bound", unit: "% of claims", short: "Outside (lower)", share: true },
  { key: "upper", label: "Share outside, upper bound", unit: "% of claims", short: "Outside (upper)", share: true },
  { key: "claims", label: "Total claims", unit: "claims", short: "Claims", share: false },
  { key: "dollars", label: "Dollars outside, lower bound", unit: "US dollars (nominal)", short: "$ outside (lower)", share: false },
];
export const DEFAULT_METRIC: MetricKey = "lower";
export const isMetric = (v: string | null): v is MetricKey => METRICS.some((m) => m.key === v);
export const metricDef = (m: MetricKey): MetricDef => METRICS.find((x) => x.key === m)!;
export const isShare = (m: MetricKey) => metricDef(m).share;

/**
 * Top-20 table for a share metric: only counties with at least this many claims in the year
 * (single-year view) or in the period (period view; periods are 4–41 years long).
 */
export const MIN_SHARE_TOP_CLAIMS = { year: 25, period: 100 } as const;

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

/** Rows of a county_year or county_period file (same columns). */
export function countyYearRecords(cy: CountyYear | CountyPeriod): CountyYearRec[] {
  return records(cy) as CountyYearRec[];
}

/** The metric's value: a percent (0–100) for shares, else a count or dollars. */
export function metricValue(r: CountyYearRec, m: MetricKey): number {
  switch (m) {
    case "lower":
      return shares(r).lower ?? 0;
    case "upper":
      return shares(r).upper ?? 0;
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
 * The upper end of a count metric over ALL county-years (from county_year/index.json), so one
 * color scale serves every year. Share metrics use the fixed SHARE_BINS instead.
 */
/** Either index (county_year or county_period): both carry per-metric maxima. */
export interface MetricRanges {
  metrics: { claims: { max: number }; paid_outside_undeclared: { max: number } };
}

export function metricMax(idx: MetricRanges, m: "claims" | "dollars"): number {
  return m === "claims" ? idx.metrics.claims.max : idx.metrics.paid_outside_undeclared.max;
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

/** Fixed 0–100% bins for the share metrics: 0 | under 10 | 10–25 | 25–50 | 50–75 | 75–100. */
export const SHARE_BINS: Bins = {
  thresholds: [Number.MIN_VALUE, 10, 25, 50, 75],
  labels: ["0%", "under 10%", "10–25%", "25–50%", "50–75%", "75–100%"],
};

/** The color bins of a metric: fixed for shares, from the index for counts and dollars. */
export function binsFor(idx: MetricRanges, m: MetricKey): Bins {
  return m === "lower" || m === "upper" ? SHARE_BINS : makeBins(metricMax(idx, m), m === "dollars");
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
  if (m === "dollars") return formatUSDCompact(v);
  if (m === "claims") return formatCount(v);
  return `${v.toFixed(1)}%`;
}

/** Map fill class of one county-year. */
export type Fill = { kind: "none" } | { kind: "few" } | { kind: "bin"; bin: number };
export function fillOf(r: CountyYearRec | undefined, m: MetricKey, b: Bins): Fill {
  if (!r || r.claims === 0) return { kind: "none" };
  if (r.claims < MIN_MAP_CLAIMS) return { kind: "few" };
  return { kind: "bin", bin: binOf(metricValue(r, m), b) };
}

/**
 * Top n counties by the metric, zeros dropped. For share metrics only counties with at least
 * MIN_SHARE_TOP_CLAIMS[view] claims (a share of 3 claims says little). Ties: more outside
 * claims (upper), then more claims, then fips.
 */
export function topCounties(rows: CountyYearRec[], m: MetricKey, n = 20, view: "year" | "period" = "year"): CountyYearRec[] {
  const min = isShare(m) ? MIN_SHARE_TOP_CLAIMS[view] : 0;
  const out = (r: CountyYearRec) => r.outside_state_declared + r.outside_undeclared;
  return rows
    .filter((r) => r.claims >= min && metricValue(r, m) > 0)
    .sort(
      (a, b) =>
        metricValue(b, m) - metricValue(a, m) || out(b) - out(a) || b.claims - a.claims || a.fips5.localeCompare(b.fips5),
    )
    .slice(0, n);
}

/** National totals of one year's county rows (for the open-year note). */
export function yearTotals(rows: CountyYearRec[]): { claims: number; lower: number | null; upper: number | null } {
  const t = rows.reduce(
    (a, r) => ({
      claims: a.claims + r.claims,
      matched: a.matched + r.matched,
      osd: a.osd + r.outside_state_declared,
      ou: a.ou + r.outside_undeclared,
    }),
    { claims: 0, matched: 0, osd: 0, ou: 0 },
  );
  const d = t.matched + t.osd + t.ou;
  return { claims: t.claims, lower: d ? (100 * t.ou) / d : null, upper: d ? (100 * (t.ou + t.osd)) / d : null };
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

/**
 * "Orleans Parish, Louisiana", but "Guam" (not "Guam, Guam") when the area is named like its
 * state or territory.
 */
export function placeName(c: { name: string; state: string }): string {
  const s = c.state ? stateName(c.state) : "";
  return !s || s === c.name ? c.name : `${c.name}, ${s}`;
}

/** The same with the state's postal code ("Orleans Parish, LA"; "Guam"). */
export function placeNameShort(c: { name: string; state: string }): string {
  return !c.state || stateName(c.state) === c.name ? c.name : `${c.name}, ${c.state}`;
}

/**
 * Slider years: FIRST_MAP_YEAR..latest year in the index. The default is the latest complete
 * year: the latest year in the data is still receiving claims (the open period, "to date").
 */
export function mapYears(idx: { years: { year: number }[] }): { min: number; max: number; dflt: number; available: Set<number> } {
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

// ---------------------------------------------------------------------------- multi-year view
export type MapViewKind = "period" | "year";
export type PeriodKey = CountyPeriod["period"];
export type PeriodInfo = CountyPeriodIndex["periods"][number];
export const DEFAULT_PERIOD: PeriodKey = "all_1986_plus";

/**
 * ?view=period|year. Without it: the year view when ?year= is given (links from before the
 * period view), else the period view. Without period files (an older export) always the year view.
 */
export function parseView(params: URLSearchParams, hasPeriods: boolean): MapViewKind {
  if (!hasPeriods) return "year";
  const v = params.get("view");
  if (v === "period" || v === "year") return v;
  return params.has("year") ? "year" : "period";
}

/**
 * ?period= among the exported periods, else the default (or the first available). Keys are
 * compared normalized, so a link to ?period=2020-26 (before 2026-12-06) opens the 2020s, and a
 * link to ?period=2020s works against an older export. The returned key is the file's own.
 */
export function parsePeriod(v: string | null, periods: PeriodInfo[]): PeriodInfo | undefined {
  const want = v == null ? null : normalizePeriod(v);
  return (
    periods.find((p) => normalizePeriod(p.period) === want) ??
    periods.find((p) => p.period === DEFAULT_PERIOD) ??
    periods[0]
  );
}

/** "1986–2026, all years (2026 to date)", "1990–1999", "2020–2026 (2026 to date)". */
export function periodLabel(p: PeriodInfo): string {
  const range = formatYearRange(p.first_year, p.last_year);
  const open = p.is_open ? ` (${p.last_year} to date)` : "";
  return p.period === "all_1986_plus" ? `${range}, all years${open}` : `${range}${open}`;
}

/** Totals of `rows` minus those of `minus` (a period without its open year). */
export function totalsWithout(rows: CountyYearRec[], minus: CountyYearRec[]) {
  const sum = (rs: CountyYearRec[]) =>
    rs.reduce(
      (a, r) => ({ claims: a.claims + r.claims, m: a.m + r.matched, o1: a.o1 + r.outside_state_declared, o2: a.o2 + r.outside_undeclared }),
      { claims: 0, m: 0, o1: 0, o2: 0 },
    );
  const a = sum(rows);
  const b = sum(minus);
  const claims = a.claims - b.claims;
  const m = a.m - b.m;
  const o1 = a.o1 - b.o1;
  const o2 = a.o2 - b.o2;
  const d = m + o1 + o2;
  return { claims, lower: d ? (100 * o2) / d : null, upper: d ? (100 * (o1 + o2)) / d : null };
}
