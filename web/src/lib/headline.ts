// Pure derivations from headline.json for the home page (no DOM; unit-tested).
import { records } from "../data/table";
import type { Headline } from "../data/types";
import { formatYearRange, normalizePeriod, openPeriod } from "./format";

export type HeadlineRecord = ReturnType<typeof headlineRecords>[number];

/** Rows with period keys normalized (an export from before 2026-12-06 says "2020-26"). */
export function headlineRecords(h: Headline) {
  return records(h).map((r) => ({ ...r, period: normalizePeriod(r.period) }));
}

export interface HeadlinePeriods {
  /** Normalized, in the file's order (chronological, ALL last). */
  periods: string[];
  /** The period still receiving claims, shown "(to date)". */
  open: string | undefined;
  /** Latest loss year in the data, when known. */
  latestYear: number | undefined;
  /** "1986–2026" (or "since 1986" when the latest year is unknown). */
  allRange: string;
}

/** Everything period-related the pages show, from the data: no year or period is hard-coded. */
export function headlinePeriods(h: Headline): HeadlinePeriods {
  // Exports from before 2026-12-06 carry no latest_loss_year; their last period was 2020-26.
  const latestYear = h.latest_loss_year ?? (h.periods.includes("2020-26") ? 2026 : undefined);
  const periods = h.periods.map(normalizePeriod);
  return {
    periods,
    open: openPeriod(periods, latestYear),
    latestYear,
    allRange: latestYear != null ? formatYearRange(1986, latestYear) : "since 1986",
  };
}

export interface Lead {
  claims: number; // all claims, loss years 1986+
  placed: number; // matched + outside (claims with a county)
  noCounty: number;
  pctNoCounty: number | null;
  claimsLower: number | null;
  claimsUpper: number | null;
  paidLower: number | null;
  paidUpper: number | null;
  /** Paid on the placed claims (same three statuses as `placed`; excludes no-county claims). */
  paidPlaced: number;
}

export function allAll(recs: HeadlineRecord[]): HeadlineRecord {
  const r = recs.find((x) => x.state === "ALL" && x.period === "ALL");
  if (!r) throw new Error("headline.json has no ALL/ALL row");
  return r;
}

export function lead(recs: HeadlineRecord[]): Lead {
  const a = allAll(recs);
  return {
    claims: a.claims,
    placed: a.matched + a.outside_state_declared + a.outside_undeclared,
    noCounty: a.no_county,
    pctNoCounty: a.pct_no_county,
    claimsLower: a.pct_outside_lower_claims,
    claimsUpper: a.pct_outside_upper_claims,
    paidLower: a.pct_outside_lower_paid,
    paidUpper: a.pct_outside_upper_paid,
    paidPlaced: a.paid_matched + a.paid_outside_state_declared + a.paid_outside_undeclared,
  };
}

export type Measure = "Claims" | "Dollars";

export interface PeriodRange {
  period: string;
  measure: Measure;
  lower: number | null;
  upper: number | null;
}

/** National rows per period (excluding the ALL rollup), in the file's period order. */
export function periodRanges(recs: HeadlineRecord[], periods: readonly string[]): PeriodRange[] {
  const out: PeriodRange[] = [];
  for (const p of periods) {
    if (p === "ALL") continue;
    const r = recs.find((x) => x.state === "ALL" && x.period === p);
    if (!r) continue;
    out.push(
      { period: p, measure: "Claims", lower: r.pct_outside_lower_claims, upper: r.pct_outside_upper_claims },
      { period: p, measure: "Dollars", lower: r.pct_outside_lower_paid, upper: r.pct_outside_upper_paid },
    );
  }
  return out;
}

/** Ranges sort by their lower bound. */
export type SortKey = "state" | "claims" | "pct_outside_lower_claims" | "pct_outside_lower_paid";

/** Default threshold of the state table's "hide small states" toggle. */
export const MIN_STATE_CLAIMS = 1000;

/** State rows for one period, sorted; nulls always last. Ties broken by state code.
 *  `minClaims` drops rows with fewer claims (in that period). */
export function stateRows(
  recs: HeadlineRecord[],
  period: string,
  key: SortKey = "pct_outside_lower_claims",
  dir: "asc" | "desc" = "desc",
  minClaims = 0,
): HeadlineRecord[] {
  const rows = recs.filter(
    (r) => r.period === period && r.state !== "ALL" && r.claims >= minClaims,
  );
  const sign = dir === "asc" ? 1 : -1;
  return rows.sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x == null && y == null) return a.state.localeCompare(b.state);
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
    return c !== 0 ? sign * c : a.state.localeCompare(b.state);
  });
}
