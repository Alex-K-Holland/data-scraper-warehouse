import { describe, expect, it } from "vitest";
import type { Headline } from "../data/types";
import {
  formatCount,
  formatCountRange,
  formatRange,
  formatUSDRange,
  formatYearRange,
  formatDate,
  formatPct,
  formatPctRange,
  formatPeriod,
  formatUSD,
  formatUSDCompact,
  normalizePeriod,
  openPeriod,
  periodOfYear,
} from "./format";
import { headlinePeriods, headlineRecords, lead, periodRanges, stateRows } from "./headline";

describe("format", () => {
  it("counts", () => {
    expect(formatCount(2318304)).toBe("2,318,304");
    expect(formatCount(0)).toBe("0");
    expect(formatCount(null)).toBe("—");
    expect(formatCount(Number.NaN)).toBe("—");
  });

  it("percent as exported (already x100)", () => {
    expect(formatPct(23.9)).toBe("23.9%");
    expect(formatPct(7)).toBe("7.0%");
    expect(formatPct(23.86, 2)).toBe("23.86%");
    expect(formatPct(0)).toBe("0.0%");
    expect(formatPct(null)).toBe("—");
  });

  it("ranges", () => {
    expect(formatPctRange(20.7, 23.9)).toBe("20.7–23.9%");
    expect(formatPctRange(6.8, 6.8)).toBe("6.8%");
    expect(formatPctRange(null, 23.9)).toBe("—");
  });

  it("dollars", () => {
    expect(formatUSD(87740873714)).toBe("$87,740,873,714");
    expect(formatUSD(null)).toBe("—");
    expect(formatUSDCompact(87740873714)).toBe("$87.7 billion");
    expect(formatUSDCompact(949_960_000)).toBe("$950.0 million");
    expect(formatUSDCompact(12505)).toBe("$12,505");
    expect(formatUSDCompact(-2_500_000)).toBe("-$2.5 million");
  });

  it("dates in UTC", () => {
    expect(formatDate("2026-11-30T15:56:34.094389Z")).toBe("November 30, 2026");
    expect(formatDate("2026-12-01T03:30:21Z")).toBe("December 1, 2026");
    expect(formatDate("1995-05-08")).toBe("May 8, 1995");
    expect(formatDate(null)).toBe("—");
    expect(formatDate("garbage")).toBe("—");
  });

  it("periods", () => {
    expect(formatPeriod("1986-89")).toBe("1986–89");
    expect(formatPeriod("2000s")).toBe("2000s");
    expect(formatPeriod("2010s")).toBe("2010s");
    expect(formatPeriod("2020s")).toBe("2020s");
    expect(formatPeriod("2020s", { open: "2020s" })).toBe("2020s (to date)");
    expect(formatPeriod("2020-26", { open: "2020s" })).toBe("2020s (to date)"); // legacy key
    expect(formatPeriod("2010s", { open: "2020s" })).toBe("2010s");
    expect(formatPeriod("ALL")).toBe("All years");
    expect(formatPeriod("ALL", { all: "1986–2026" })).toBe("1986–2026");
  });

  it("periods: legacy keys, decade of a year, the open period", () => {
    expect(normalizePeriod("2020-26")).toBe("2020s");
    expect(normalizePeriod("1990s")).toBe("1990s");
    expect([1986, 1989, 1990, 2026, 2027, 2030].map(periodOfYear)).toEqual([
      "1986-89", "1986-89", "1990s", "2020s", "2020s", "2030s"]);
    expect(openPeriod(["1990s", "2020s", "ALL"], 2027)).toBe("2020s");
    expect(openPeriod(["2020s", "ALL"], 2030)).toBe("2030s");
    expect(openPeriod(["1986-89", "2020-26", "1990s", "ALL"])).toBe("2020s"); // no latest year
    expect(openPeriod(["ALL"])).toBeUndefined();
  });
});

// A tiny headline.json in the export's shape (21 columns).
const COLS = [
  "state", "period", "claims", "matched", "outside_state_declared", "outside_undeclared",
  "no_county", "pct_outside_upper_claims", "pct_outside_lower_claims", "pct_outside_upper_paid",
  "pct_outside_lower_paid", "pct_no_county", "is_small_cell", "paid_total", "paid_matched",
  "paid_outside_state_declared", "paid_outside_undeclared", "paid_no_county", "avg_paid_matched",
  "avg_paid_outside_state_declared", "avg_paid_outside_undeclared",
] as const;

function row(state: string, period: string, claims: number, lo: number | null, up: number | null,
  plo: number | null, pup: number | null, small = false): Headline["rows"][number] {
  return [state, period as Headline["rows"][number][1], claims, 10, 1, 2, 1, up, lo, pup, plo, 1.0,
    small, 105, 90, 4, 6, 5, 9, 4, 3];
}

const H: Headline = {
  schema_version: 1,
  periods: ["1990s", "2000s", "ALL"],
  columns: COLS as unknown as Headline["columns"],
  rows: [
    row("ALL", "1990s", 200, 25.5, 31.7, 14.5, 18.7),
    row("ALL", "2000s", 300, 16.7, 18.7, 5.1, 5.7),
    row("ALL", "ALL", 2318304, 20.7, 23.9, 6.8, 7.8),
    row("TX", "ALL", 500, 10.0, 12.0, 3.0, 4.0),
    row("LA", "ALL", 900, 30.0, 40.0, 9.0, 12.0),
    row("GU", "ALL", 20, null, null, null, null, true),
    row("AK", "ALL", 50, 10.0, 11.0, 2.0, 2.5, true),
    row("TX", "1990s", 100, 5.0, 6.0, 1.0, 2.0),
  ],
};

describe("headline derivations", () => {
  const recs = headlineRecords(H);

  it("lead comes from the ALL/ALL row", () => {
    const l = lead(recs);
    expect(l).toMatchObject({ claims: 2318304, claimsLower: 20.7, claimsUpper: 23.9,
      paidLower: 6.8, paidUpper: 7.8, placed: 13 });
  });

  it("lead: placed claims and their dollars come from the same three statuses", () => {
    // matched 10 + outside 1 + 2 = 13 claims; paid 90 + 4 + 6 = 100, not paid_total 105
    // (which includes the 5 paid on no-county claims).
    const l = lead(recs);
    expect(l.placed).toBe(13);
    expect(l.paidPlaced).toBe(100);
    expect(l.paidPlaced).not.toBe(recs.find((r) => r.state === "ALL" && r.period === "ALL")?.paid_total);
  });

  it("period ranges skip ALL and keep period order", () => {
    const r = periodRanges(recs, H.periods);
    expect(r.map((x) => `${x.period}/${x.measure}`)).toEqual([
      "1990s/Claims", "1990s/Dollars", "2000s/Claims", "2000s/Dollars"]);
    expect(r[1]).toMatchObject({ lower: 14.5, upper: 18.7 });
  });

  it("state rows: one period, ALL excluded, sorted by lower bound desc, nulls last", () => {
    expect(stateRows(recs, "ALL").map((r) => r.state)).toEqual(["LA", "AK", "TX", "GU"]);
    expect(stateRows(recs, "ALL", "pct_outside_lower_claims", "asc").map((r) => r.state))
      .toEqual(["AK", "TX", "LA", "GU"]);
    expect(stateRows(recs, "ALL", "state", "asc").map((r) => r.state))
      .toEqual(["AK", "GU", "LA", "TX"]);
    expect(stateRows(recs, "1990s").map((r) => r.state)).toEqual(["TX"]);
  });

  it("state rows: sort by the lower bound of dollars", () => {
    expect(stateRows(recs, "ALL", "pct_outside_lower_paid").map((r) => r.state))
      .toEqual(["LA", "TX", "AK", "GU"]);
  });

  it("state rows: minClaims hides small states and territories (per period)", () => {
    expect(stateRows(recs, "ALL", "pct_outside_lower_claims", "desc", 100).map((r) => r.state))
      .toEqual(["LA", "TX"]);
    expect(stateRows(recs, "ALL", "claims", "desc", 600).map((r) => r.state)).toEqual(["LA"]);
    expect(stateRows(recs, "1990s", "claims", "desc", 101)).toEqual([]);
  });

  it("throws without an ALL/ALL row", () => {
    expect(() => lead(recs.filter((r) => r.period !== "ALL"))).toThrow(/ALL\/ALL/);
  });
});

describe("ranges collapse when both ends format identically (site-wide rule)", () => {
  it("formatRange", () => {
    expect(formatRange(1, 2, String)).toBe("1–2");
    expect(formatRange(1.04, 1.01, (v) => v.toFixed(1))).toBe("1.0");
  });
  it("dollars, counts, percents, years", () => {
    expect(formatUSDRange(1_234_000, 1_249_000)).toBe("$1.2 million");
    expect(formatUSDRange(1_234_000, 3_400_000)).toBe("$1.2 million–$3.4 million");
    expect(formatUSDRange(123_686, 123_686)).toBe("$123,686");
    expect(formatCountRange(37, 37)).toBe("37");
    expect(formatCountRange(37, 294)).toBe("37–294");
    expect(formatPctRange(100, 100)).toBe("100.0%");
    expect(formatPctRange(20.71, 20.74)).toBe("20.7%");
    expect(formatPctRange(20.7, 23.0)).toBe("20.7–23.0%");
    expect(formatYearRange(1986, 2026)).toBe("1986–2026");
    expect(formatYearRange(2026, 2026)).toBe("2026");
  });
});

describe("headline periods come from the data", () => {
  const H2 = (periods: string[], latest?: number): Headline => ({
    ...H,
    periods,
    ...(latest != null ? { latest_loss_year: latest } : {}),
    rows: periods.map((p) => row("ALL", p, 100, 10, 20, 1, 2)),
  });

  it("an export from before 2026-12-06: 2020-26 read as the open 2020s, latest year 2026", () => {
    const hp = headlinePeriods(H2(["1986-89", "2010s", "2020-26", "ALL"]));
    expect(hp).toEqual({ periods: ["1986-89", "2010s", "2020s", "ALL"], open: "2020s",
      latestYear: 2026, allRange: "1986–2026" });
    expect(headlineRecords(H2(["2020-26", "ALL"])).map((r) => r.period)).toEqual(["2020s", "ALL"]);
  });

  it("a synthetic 2027 loss: still the 2020s, labels run to 2027", () => {
    const hp = headlinePeriods(H2(["2010s", "2020s", "ALL"], 2027));
    expect(hp).toMatchObject({ open: "2020s", latestYear: 2027, allRange: "1986–2027" });
    expect(hp.periods.map((p) => formatPeriod(p, { all: `All years, ${hp.allRange}`, open: hp.open })))
      .toEqual(["2010s", "2020s (to date)", "All years, 1986–2027"]);
  });

  it("2030: a new open decade, the 2020s close", () => {
    const hp = headlinePeriods(H2(["2020s", "2030s", "ALL"], 2030));
    expect(hp.open).toBe("2030s");
    expect(formatPeriod("2020s", { open: hp.open })).toBe("2020s");
  });
});
