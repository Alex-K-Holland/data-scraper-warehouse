// Pure derivations from headline.json for the home page (no DOM; unit-tested).
import { records } from "../data/table";
import type { Headline } from "../data/types";

export type HeadlineRecord = ReturnType<typeof headlineRecords>[number];

export function headlineRecords(h: Headline) {
  return records(h);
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
  paidTotal: number;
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
    paidTotal: a.paid_total,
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

export type SortKey =
  | "state"
  | "claims"
  | "pct_outside_lower_claims"
  | "pct_outside_upper_claims"
  | "pct_outside_lower_paid"
  | "pct_outside_upper_paid";

/** State rows for one period, sorted; nulls always last. Ties broken by state code. */
export function stateRows(
  recs: HeadlineRecord[],
  period: string,
  key: SortKey = "pct_outside_lower_claims",
  dir: "asc" | "desc" = "desc",
): HeadlineRecord[] {
  const rows = recs.filter((r) => r.period === period && r.state !== "ALL");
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
