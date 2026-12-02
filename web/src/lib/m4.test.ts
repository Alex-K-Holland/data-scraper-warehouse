import { describe, expect, it } from "vitest";
import type { CountyYear, CountyYearIndex, DisastersIndex, Events } from "../data/types";
import {
  binOf,
  cleanCountyName,
  countyYearRecords,
  fillOf,
  formatCountRange,
  formatUSDRange,
  formatUSDShort,
  makeBins,
  mapYears,
  metricMax,
  metricValue,
  parseYear,
  shares,
  topCounties,
} from "./countyYear";
import { disasterRecords, filterDisasters, incidentPeriod, relevanceLabel, sortDisasters } from "./disasters";
import { eventRecords, filterEvents, formatGap, gapSide, sortEvents } from "./events";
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

  it("metric values and shares", () => {
    const h = recs[0]!;
    expect([metricValue(h, "lower"), metricValue(h, "upper"), metricValue(h, "dollars"), metricValue(h, "claims")])
      .toEqual([40, 100, 4e6, 1000]);
    expect(shares(h)).toEqual({ lower: 4, upper: 10 });
    expect(shares(recs[3]!)).toEqual({ lower: null, upper: null });
  });

  it("fixed bins from the index (log decades), same for every year", () => {
    expect(metricMax(IDX, "upper")).toBe(8129 + 13675);
    const b = makeBins(metricMax(IDX, "lower"), false);
    expect(b.thresholds).toEqual([1, 10, 100, 1000]);
    expect(b.labels).toEqual(["0", "1–9", "10–99", "100–999", "1,000+"]);
    expect(makeBins(71538, false).labels.at(-1)).toBe("10,000+");
    const d = makeBins(metricMax(IDX, "dollars"), true);
    expect(d.thresholds).toEqual([1, 1e5, 1e6, 1e7, 1e8]);
    expect(d.labels).toEqual(["0", "under $100k", "$100k–$1M", "$1M–$10M", "$10M–$100M", "$100M+"]);
    expect([0, 1, 9, 10, 999, 1000, 5e4].map((v) => binOf(v, b))).toEqual([0, 1, 1, 2, 3, 4, 4]);
  });

  it("fill: none, few (< 10 claims) greyed, else a bin", () => {
    const b = makeBins(8129, false);
    expect(fillOf(undefined, "lower", b)).toEqual({ kind: "none" });
    expect(fillOf(recs[3], "lower", b)).toEqual({ kind: "none" });
    expect(fillOf(recs[2], "lower", b)).toEqual({ kind: "few" });
    expect(fillOf(recs[0], "lower", b)).toEqual({ kind: "bin", bin: 2 });
    expect(fillOf(recs[0], "claims", b)).toEqual({ kind: "bin", bin: 4 });
  });

  it("top counties by metric, zeros dropped", () => {
    expect(topCounties(countyYearRecords(CY), "lower").map((r) => r.fips5)).toEqual(["48201", "22071", "01001"]);
    expect(topCounties(countyYearRecords(CY), "upper", 1).map((r) => r.fips5)).toEqual(["48201"]);
  });

  it("years: slider from 1978, default the latest complete year, ?year= parsing", () => {
    const y = mapYears(IDX);
    expect([y.min, y.max, y.dflt]).toEqual([1978, 2026, 2025]);
    expect(parseYear("2017", 1978, 2026, 2025)).toBe(2017);
    expect(parseYear("1950", 1978, 2026, 2025)).toBe(2025);
    expect(parseYear("x", 1978, 2026, 2025)).toBe(2025);
    expect(parseYear(null, 1978, 2026, 2025)).toBe(2025);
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
