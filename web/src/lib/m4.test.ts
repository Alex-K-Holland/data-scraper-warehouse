import { describe, expect, it } from "vitest";
import { lagMonths } from "./lag";
import type { CountyYear, CountyYearIndex, DisastersIndex, Events } from "../data/types";
import {
  binOf,
  cleanCountyName,
  countyYearRecords,
  fillOf,
  formatMetric,
  isMetric,
  formatCountRange,
  formatUSDRange,
  formatUSDShort,
  SHARE_BINS,
  binsFor,
  makeBins,
  mapYears,
  metricMax,
  metricValue,
  parseYear,
  shares,
  topCounties,
  yearTotals,
  MIN_SHARE_TOP_CLAIMS,
  placeName,
  placeNameShort,
  parsePeriod,
  parseView,
  periodLabel,
  totalsWithout,
  type PeriodInfo,
} from "./countyYear";
import { disasterRecords, filterDisasters, incidentPeriod, relevanceLabel, sortDisasters } from "./disasters";
import { eventBadges, eventRecords, filterEvents, formatGap, gapSide, sortEvents } from "./events";
import { decodeGeo, neighbor } from "./geo";
import { nextSort } from "./sort";
import countiesTopo from "us-atlas/counties-10m.json?raw";

const CY: CountyYear = {
  schema_version: 1,
  year: 2017,
  is_reliable_period: true,
  columns: ["fips5", "in_designation_gap", "claims", "matched", "outside_state_declared", "outside_undeclared",
    "paid_total", "paid_matched", "paid_outside_state_declared", "paid_outside_undeclared", "flood_declarations"],
  rows: [
    ["48201", false, 1000, 900, 60, 40, 9e7, 8e7, 6e6, 4e6, 2],
    ["22071", true, 50, 0, 30, 20, 1e6, 0, 6e5, 4e5, 0],
    ["01001", false, 6, 0, 0, 6, 1000, 0, 0, 1000, 1],
    ["01003", false, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  ],
};
const IDX = {
  schema_version: 1,
  years: [{ year: 1959, is_reliable_period: false, rows: 1 }, { year: 1978, is_reliable_period: false, rows: 9 }, { year: 2026, is_reliable_period: true, rows: 5 }],
  metrics: Object.fromEntries(
    ["claims", "matched", "outside_state_declared", "outside_undeclared", "paid_total", "paid_matched",
      "paid_outside_state_declared", "paid_outside_undeclared", "flood_declarations"].map((k) => [k, { min: 0, max: 0, min_reliable: 0, max_reliable: 0 }]),
  ),
} as unknown as CountyYearIndex;
IDX.metrics.claims.max = 71538;
IDX.metrics.outside_undeclared.max = 8129;
IDX.metrics.outside_state_declared.max = 13675;
IDX.metrics.paid_outside_undeclared.max = 140634236;

describe("county-year metrics", () => {
  const recs = countyYearRecords(CY);

  it("metric values: shares in percent for lower/upper, counts and dollars otherwise", () => {
    const h = recs[0]!;
    expect([metricValue(h, "lower"), metricValue(h, "upper"), metricValue(h, "dollars"), metricValue(h, "claims")])
      .toEqual([4, 10, 4e6, 1000]);
    expect(shares(h)).toEqual({ lower: 4, upper: 10 });
    expect(shares(recs[3]!)).toEqual({ lower: null, upper: null });
    expect(metricValue(recs[3]!, "lower")).toBe(0);
    expect(metricValue(recs[1]!, "upper")).toBe(100);
  });

  it("share metrics: fixed 0–100% bins, the same for every year", () => {
    expect(binsFor(IDX, "lower")).toBe(SHARE_BINS);
    expect(binsFor(IDX, "upper")).toBe(SHARE_BINS);
    expect(SHARE_BINS.labels).toEqual(["0%", "under 10%", "10–25%", "25–50%", "50–75%", "75–100%"]);
    expect([0, 0.1, 9.99, 10, 24.9, 25, 50, 74.9, 75, 100].map((v) => binOf(v, SHARE_BINS)))
      .toEqual([0, 1, 1, 2, 2, 3, 4, 4, 5, 5]);
  });

  it("count metrics keep log-decade bins from the index", () => {
    expect(metricMax(IDX, "claims")).toBe(71538);
    expect(binsFor(IDX, "claims").labels).toEqual(["0", "1–9", "10–99", "100–999", "1,000–9,999", "10,000+"]);
    const b = makeBins(8129, false);
    expect(b.thresholds).toEqual([1, 10, 100, 1000]);
    expect(b.labels).toEqual(["0", "1–9", "10–99", "100–999", "1,000+"]);
    const d = binsFor(IDX, "dollars");
    expect(d.thresholds).toEqual([1, 1e5, 1e6, 1e7, 1e8]);
    expect(d.labels).toEqual(["0", "under $100k", "$100k–$1M", "$1M–$10M", "$10M–$100M", "$100M+"]);
    expect([0, 1, 9, 10, 999, 1000, 5e4].map((v) => binOf(v, b))).toEqual([0, 1, 1, 2, 3, 4, 4]);
  });

  it("fill: none, few (< 10 claims) greyed and not colored, else a bin", () => {
    expect(fillOf(undefined, "lower", SHARE_BINS)).toEqual({ kind: "none" });
    expect(fillOf(recs[3], "lower", SHARE_BINS)).toEqual({ kind: "none" });
    expect(fillOf(recs[2], "lower", SHARE_BINS)).toEqual({ kind: "few" }); // 6 claims, 100% outside
    expect(fillOf(recs[0], "lower", SHARE_BINS)).toEqual({ kind: "bin", bin: 1 }); // 4%
    expect(fillOf(recs[1], "upper", SHARE_BINS)).toEqual({ kind: "bin", bin: 5 }); // 100%
    expect(fillOf(recs[0], "claims", binsFor(IDX, "claims"))).toEqual({ kind: "bin", bin: 4 });
  });

  it("top counties: shares only from >= 25 claims; counts from any", () => {
    // 01001 (6 claims, 100%) is excluded for shares; 22071 (50 claims, 40%) leads the lower share.
    expect(topCounties(recs, "lower").map((r) => r.fips5)).toEqual(["22071", "48201"]);
    expect(topCounties(recs, "upper", 1).map((r) => r.fips5)).toEqual(["22071"]);
    expect(topCounties(recs, "claims").map((r) => r.fips5)).toEqual(["48201", "22071", "01001"]);
    expect(topCounties(recs, "dollars").map((r) => r.fips5)).toEqual(["48201", "22071", "01001"]);
  });

  it("top counties for a period: shares only from >= 100 claims", () => {
    // 22071 has 50 claims: enough for a single year, not for a period.
    expect(MIN_SHARE_TOP_CLAIMS).toEqual({ year: 25, period: 100 });
    expect(topCounties(recs, "lower", 20, "period").map((r) => r.fips5)).toEqual(["48201"]);
    expect(topCounties(recs, "claims", 20, "period").map((r) => r.fips5)).toEqual(["48201", "22071", "01001"]);
  });

  it("place names: no repeat when the area is named like its territory", () => {
    expect(placeName({ name: "Guam", state: "GU" })).toBe("Guam");
    expect(placeName({ name: "Orleans Parish", state: "LA" })).toBe("Orleans Parish, Louisiana");
    expect(placeNameShort({ name: "Guam", state: "GU" })).toBe("Guam");
    expect(placeNameShort({ name: "Orleans Parish", state: "LA" })).toBe("Orleans Parish, LA");
    expect(placeName({ name: "County 99999", state: "" })).toBe("County 99999");
  });

  it("year totals for the open-year note", () => {
    expect(yearTotals(recs)).toEqual({ claims: 1056, lower: (100 * 66) / 1056, upper: (100 * 156) / 1056 });
    expect(yearTotals([])).toEqual({ claims: 0, lower: null, upper: null });
  });

  it("years: slider from 1978, default the latest complete year, ?year= parsing", () => {
    const y = mapYears(IDX);
    expect([y.min, y.max, y.dflt]).toEqual([1978, 2026, 2025]);
    expect(parseYear("2017", 1978, 2026, 2025)).toBe(2017);
    expect(parseYear("1950", 1978, 2026, 2025)).toBe(2025);
    expect(parseYear("x", 1978, 2026, 2025)).toBe(2025);
    expect(parseYear(null, 1978, 2026, 2025)).toBe(2025);
  });

  it("deep-link metric values", () => {
    expect(["lower", "upper", "claims", "dollars"].map(isMetric)).toEqual([true, true, true, true]);
    expect(isMetric("share")).toBe(false);
    expect(isMetric(null)).toBe(false);
    expect(formatMetric(37.25, "lower")).toBe("37.3%");
    expect(formatMetric(1234, "claims")).toBe("1,234");
  });

  it("formatting", () => {
    expect(cleanCountyName("Ocean (County)")).toBe("Ocean County");
    expect(cleanCountyName("Orleans (Parish)")).toBe("Orleans Parish");
    expect(cleanCountyName("Fairfield (County)(in PMSA 1160,1930,5760,8040)")).toBe("Fairfield County");
    expect(cleanCountyName("Guam (County-equivalent)")).toBe("Guam");
    expect(cleanCountyName("Baltimore")).toBe("Baltimore");
    expect(formatUSDRange(0, 0)).toBe("$0");
    expect(formatUSDRange(92642, 3.3e6)).toBe("$92,642–$3.3 million");
    expect(formatCountRange(37, 294)).toBe("37–294");
    expect(formatUSDShort(1e5)).toBe("$100k");
    expect(formatUSDShort(1.5e6)).toBe("$1.5M");
  });
});

const DI: DisastersIndex = {
  schema_version: 1,
  columns: ["disaster_number", "declaration_string", "declaration_type", "incident_type", "title", "state_code",
    "declaration_date", "incident_begin_date", "incident_end_date", "claims", "total_paid", "flood_relevance_reason"],
  rows: [
    [4332, "DR-4332-TX", "DR", "Hurricane", "HURRICANE HARVEY", "TX", "2017-08-25", "2017-08-23", "2017-09-15", 91857, 9e9, "incident_type"],
    [1049, "DR-1049-LA", "DR", "Severe Storm", "SEVERE STORMS AND FLOODING", "LA", "1995-05-10", "1995-05-08", "1995-05-12", 500, 1e7, "incident_type"],
    [3500, "EM-3500-TX", "EM", "Fire", "WILDFIRES AND DEBRIS FLOWS", "TX", "2017-01-02", "2017-01-01", null, 3, 1e4, "title"],
    [10, "DR-10-LA", "DR", "Flood", "FLOOD", "LA", "1954-01-01", null, null, 0, 0, "incident_type"],
  ],
};

describe("disasters", () => {
  const recs = disasterRecords(DI);
  it("filters: claims > 0, search by number/title/state, state, type, year", () => {
    expect(filterDisasters(recs, {}).map((d) => d.disaster_number)).toEqual([4332, 1049, 3500]);
    expect(filterDisasters(recs, { q: "4332" }).map((d) => d.disaster_number)).toEqual([4332]);
    expect(filterDisasters(recs, { q: "DR-1049" }).map((d) => d.disaster_number)).toEqual([1049]);
    expect(filterDisasters(recs, { q: "harvey" }).map((d) => d.disaster_number)).toEqual([4332]);
    expect(filterDisasters(recs, { q: "louisiana" }).map((d) => d.disaster_number)).toEqual([1049]);
    expect(filterDisasters(recs, { state: "TX", type: "EM" }).map((d) => d.disaster_number)).toEqual([3500]);
    expect(filterDisasters(recs, { year: 1995 }).map((d) => d.disaster_number)).toEqual([1049]);
  });
  it("sorts by claims and $; relevance; incident period", () => {
    expect(sortDisasters(recs, "total_paid", "asc").map((d) => d.disaster_number)).toEqual([10, 3500, 1049, 4332]);
    expect(sortDisasters(recs, "declaration_date", "desc")[0]!.disaster_number).toBe(4332);
    expect(relevanceLabel(recs[0]!)).toBe("Incident type: Hurricane");
    expect(relevanceLabel(recs[2]!)).toMatch(/^Title names a flood hazard/);
    expect(incidentPeriod(recs[0]!)).toBe("August 23, 2017 – September 15, 2017");
    expect(incidentPeriod(recs[2]!)).toBe("January 1, 2017 (no end date)");
    expect(incidentPeriod(recs[3]!)).toBe("—");
  });
});

const EV: Events = {
  schema_version: 1,
  default_filter: { match_status: "outside_undeclared", is_reliable_period: true },
  columns: ["fips5", "loss_date", "match_status", "is_reliable_period", "in_designation_gap", "claims", "paid",
    "avg_paid", "state_disaster_number", "state_disaster_title", "nearest_disaster_number", "nearest_title", "gap_days"],
  rows: [
    ["22071", "1995-05-08", "outside_state_declared", true, true, 11863, 1e8, 8430, 1049, "SEVERE STORMS", 1049, "X", 1200],
    ["48201", "2016-04-18", "outside_undeclared", true, false, 500, 1e7, 20000, null, null, 4332, "HURRICANE HARVEY", 492],
    ["36059", "1978-01-08", "outside_undeclared", false, false, 10, 13861, 1386, null, null, null, null, null],
    ["48201", "2018-01-01", "outside_undeclared", true, false, 20, 1e5, 5000, null, null, 4332, "HURRICANE HARVEY", 108],
  ],
};

describe("undeclared flood events", () => {
  const recs = eventRecords(EV);
  const st = (f: string) => ({ "22071": "LA", "48201": "TX", "36059": "NY" })[f] ?? "";
  it("default filter = outside_undeclared, 1986+; toggles add the rest", () => {
    expect(filterEvents(recs, { includeStateDeclared: false, includeEarly: false }, st).length).toBe(2);
    expect(filterEvents(recs, { includeStateDeclared: true, includeEarly: false }, st).length).toBe(3);
    expect(filterEvents(recs, { includeStateDeclared: true, includeEarly: true }, st).length).toBe(4);
    expect(filterEvents(recs, { includeStateDeclared: true, includeEarly: true, state: "TX" }, st).length).toBe(2);
  });
  it("badges: designation gap (Orleans 1995, in a gap) and before 1986", () => {
    expect(eventBadges(recs[0]!)).toEqual(["designation gap"]);
    expect(eventBadges(recs[1]!)).toEqual([]);
    expect(eventBadges(recs[2]!)).toEqual(["before 1986"]);
    expect(eventBadges({ in_designation_gap: true, is_reliable_period: false })).toEqual(["designation gap", "before 1986"]);
  });
  it("sorts, nulls last", () => {
    expect(sortEvents(recs, "claims", "desc").map((e) => e.claims)).toEqual([11863, 500, 20, 10]);
    expect(sortEvents(recs, "gap_days", "asc").map((e) => e.gap_days)).toEqual([108, 492, 1200, null]);
    expect(sortEvents(recs, "gap_days", "desc").map((e) => e.gap_days)).toEqual([1200, 492, 108, null]);
  });
  it("gap side relative to the nearest declaration's period", () => {
    const h = { incident_begin_date: "2017-08-23" };
    expect(gapSide(recs[1]!, h)).toBe("before");
    expect(gapSide(recs[3]!, h)).toBe("after");
    expect(gapSide(recs[3]!, undefined)).toBeNull();
    expect(formatGap(492, "before")).toBe("492 days before");
    expect(formatGap(1, null)).toBe("1 day");
    expect(formatGap(null, null)).toBe("—");
  });
});

describe("geo", () => {
  it("decodes us-atlas counties (2017 boundaries) with 5-digit ids", () => {
    const topo = JSON.parse(countiesTopo);
    const g = decodeGeo(topo);
    expect(g.counties.length).toBe(3231);
    expect(g.byFips.get("48201")?.properties.name).toBe("Harris");
    expect(g.byFips.has("01001")).toBe(true);
    expect(g.states.type).toBe("MultiLineString");
  });

  it("keyboard neighbor by direction", () => {
    const pts = [
      { fips: "a", c: [0, 0] as [number, number] },
      { fips: "e", c: [10, 1] as [number, number] },
      { fips: "far-e", c: [30, 0] as [number, number] },
      { fips: "s", c: [0, 10] as [number, number] },
      { fips: "ne", c: [5, -8] as [number, number] },
    ];
    expect(neighbor(pts, "a", "right")).toBe("e");
    expect(neighbor(pts, "a", "down")).toBe("s");
    expect(neighbor(pts, "a", "up")).toBe("ne");
    expect(neighbor(pts, "a", "left")).toBeNull();
    expect(neighbor(pts, "missing", "left")).toBeNull();
  });

  it("sort toggling", () => {
    expect(nextSort({ key: "claims", dir: "desc" }, "claims")).toEqual({ key: "claims", dir: "asc" });
    expect(nextSort({ key: "claims", dir: "desc" }, "loss_date")).toEqual({ key: "loss_date", dir: "desc" });
    expect(nextSort({ key: "claims", dir: "desc" }, "name", ["name"])).toEqual({ key: "name", dir: "asc" });
  });
});

describe("multi-year map view", () => {
  const P: PeriodInfo[] = [
    { period: "all_1986_plus", first_year: 1986, last_year: 2026, is_open: true, rows: 3 },
    { period: "1990s", first_year: 1990, last_year: 1999, is_open: false, rows: 2 },
    { period: "2020-26", first_year: 2020, last_year: 2026, is_open: true, rows: 2 },
  ];
  const q = (s: string) => new URLSearchParams(s);

  it("view: period by default, year for old ?year= links, explicit view wins", () => {
    expect(parseView(q(""), true)).toBe("period");
    expect(parseView(q("year=2017"), true)).toBe("year");
    expect(parseView(q("view=year"), true)).toBe("year");
    expect(parseView(q("view=period&year=2017"), true)).toBe("period");
    expect(parseView(q("view=nonsense"), true)).toBe("period");
    expect(parseView(q("view=period"), false)).toBe("year"); // older export without period files
  });

  it("period: ?period= among the exported ones, else all years", () => {
    expect(parsePeriod("1990s", P)?.period).toBe("1990s");
    // Old export (file key 2020-26): old and new links both open it, by its file key.
    expect(parsePeriod("2020-26", P)?.period).toBe("2020-26");
    expect(parsePeriod("2020s", P)?.period).toBe("2020-26");
    expect(parsePeriod("1980s", P)?.period).toBe("all_1986_plus");
    expect(parsePeriod(null, P)?.period).toBe("all_1986_plus");
    expect(parsePeriod(null, [])).toBeUndefined();
  });

  it("period: new export (file key 2020s) still opens old ?period=2020-26 links", () => {
    const P2 = P.map((p) => (p.period === "2020-26" ? { ...p, period: "2020s" } : p));
    expect(parsePeriod("2020-26", P2)?.period).toBe("2020s");
    expect(parsePeriod("2020s", P2)?.period).toBe("2020s");
  });

  it("period labels follow a synthetic 2027 latest year", () => {
    expect(periodLabel({ period: "2020s", first_year: 2020, last_year: 2027, is_open: true, rows: 1 }))
      .toBe("2020–2027 (2027 to date)");
    expect(periodLabel({ period: "all_1986_plus", first_year: 1986, last_year: 2027, is_open: true, rows: 1 }))
      .toBe("1986–2027, all years (2027 to date)");
  });

  it("period labels carry the actual year range", () => {
    expect(P.map(periodLabel)).toEqual([
      "1986–2026, all years (2026 to date)",
      "1990–1999",
      "2020–2026 (2026 to date)",
    ]);
  });

  it("totals without the open year", () => {
    const rows = [rec("1", 100, 80, 10, 10), rec("2", 50, 40, 0, 10)];
    const latest = [rec("1", 20, 0, 0, 20)];
    // 130 claims left: matched 120, osd 10, ou 0 -> 0% / 7.69%
    const w = totalsWithout(rows, latest);
    expect(w.claims).toBe(130);
    expect(w.lower).toBeCloseTo(0);
    expect(w.upper).toBeCloseTo((100 * 10) / 130);
    expect(totalsWithout([], [])).toEqual({ claims: 0, lower: null, upper: null });
  });

  it("lag in months for 'roughly the last N months'", () => {
    expect([115, 62, 10, 200].map(lagMonths)).toEqual([4, 2, 1, 7]);
  });
});

function rec(fips5: string, claims: number, matched: number, osd: number, ou: number) {
  return {
    fips5, in_designation_gap: false, claims, matched, outside_state_declared: osd, outside_undeclared: ou,
    paid_total: 0, paid_matched: 0, paid_outside_state_declared: 0, paid_outside_undeclared: 0, flood_declarations: 0,
  };
}
