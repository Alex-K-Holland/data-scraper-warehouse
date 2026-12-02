import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CountyMap, type FillToken } from "../components/CountyMap";
import { MapLegend } from "../components/MapLegend";
import { data } from "../data/client";
import type { Counties } from "../data/types";
import { useData } from "../data/useData";
import {
  DEFAULT_METRIC,
  METRICS,
  MIN_MAP_CLAIMS,
  RELIABLE_FROM,
  countyLabel,
  countyYearRecords,
  fillOf,
  formatCountRange,
  formatMetric,
  formatUSDRange,
  isFips,
  isMetric,
  binsFor,
  mapYears,
  MIN_SHARE_TOP_CLAIMS,
  isShare,
  yearTotals,
  metricValue,
  parseYear,
  shares,
  topCounties,
  type CountyYearRec,
  type MetricKey,
} from "../lib/countyYear";
import { formatCount, formatDate, formatPctRange, formatUSDCompact } from "../lib/format";
import { STATE_FIPS, loadGeo } from "../lib/geo";
import { useTitle } from "../lib/site";
import { stateName } from "../lib/states";

const MAPPED_STATES = new Set(Object.values(STATE_FIPS));
const PLAY_MS = 1200;

export function CountyDetails({
  r,
  fips,
  counties,
  year,
}: {
  r: CountyYearRec | undefined;
  fips: string;
  counties: Counties;
  year: number;
}) {
  const c = countyLabel(counties, fips);
  const head = (
    <p className="tip-title">
      {c.name}
      {c.state && `, ${stateName(c.state)}`} · {year}
    </p>
  );
  if (!r || r.claims === 0) return <>{head}<p>No claims this year.</p></>;
  const s = shares(r);
  return (
    <>
      {head}
      <dl className="tip-dl">
        <dt>Claims</dt>
        <dd>{formatCount(r.claims)}</dd>
        <dt>Matched to a flood declaration</dt>
        <dd>{formatCount(r.matched)}</dd>
        <dt>Outside (lower–upper)</dt>
        <dd>
          {formatCountRange(r.outside_undeclared, r.outside_undeclared + r.outside_state_declared)} (
          {formatPctRange(s.lower, s.upper)})
        </dd>
        <dt>Paid outside (lower–upper)</dt>
        <dd>
          {formatUSDRange(r.paid_outside_undeclared, r.paid_outside_undeclared + r.paid_outside_state_declared)}
        </dd>
        <dt>Paid, all claims</dt>
        <dd>{formatUSDCompact(r.paid_total)}</dd>
      </dl>
      {r.claims < MIN_MAP_CLAIMS && <p className="tip-flag">Fewer than {MIN_MAP_CLAIMS} claims (greyed).</p>}
      {r.in_designation_gap && <p className="tip-flag">In a designation gap: FEMA has no designation record for this county for 10+ years around this date.</p>}
      {year < RELIABLE_FROM && <p className="tip-flag">Before 1986: less reliable.</p>}
    </>
  );
}

/**
 * Median days from a flood's start to FEMA's major-disaster declaration, flood-relevant DRs with
 * incidents in 2021–25 (core.dim_disaster, checked 2026-12-02; p90 115 days).
 */
const DR_LAG_MEDIAN_DAYS = 62;

/** Why the latest (open) year looks the way it does; figures from the data, not hard-coded. */
function OpenYearNote({ year, rows }: { year: number; rows: CountyYearRec[] }) {
  const m = useData("manifest", () => data.manifest());
  const prev = useData(`cy-${year - 1}`, () => data.countyYear(year - 1));
  const t = yearTotals(rows);
  const p = prev.state === "ready" ? yearTotals(countyYearRecords(prev.value)) : null;
  const claimsAsOf =
    m.state === "ready" ? m.value.data_as_of.datasets.find((d) => d.dataset === "NfipClaims")?.fema_last_refresh : null;
  if (!t.claims) return null;
  return (
    <div className="note warn open-year">
      <p>
        <strong>{year} is not complete.</strong> The data runs to FEMA's claims update of{" "}
        {formatDate(claimsAsOf)}. So far {formatCount(t.claims)} claims, of which{" "}
        {formatPctRange(t.lower, t.upper)} fell outside a declared flood disaster: a much higher
        share than in years with a large declared flood (under 10% in 2017 and 2024), for three
        reasons.
      </p>
      <ul>
        <li>
          No large declared flood yet: most of this year's claims come from local floods that
          FEMA has not declared, and such counties show up as 100% outside. Years without a big
          declared event always look like this
          {p?.lower != null && (
            <>
              {" "}
              ({year - 1}: {formatPctRange(p.lower, p.upper)} of {formatCount(p.claims)} claims)
            </>
          )}
          .
        </li>
        <li>
          Declarations come later: FEMA declares a major disaster a median of{" "}
          {DR_LAG_MEDIAN_DAYS} days after a flood begins. Claims from recent floods may still be
          matched when a declaration follows; the shares then fall.
        </li>
        <li>Claims keep arriving for months after a flood, so the counts will grow.</li>
      </ul>
    </div>
  );
}

export function MapPage() {
  useTitle("Map");
  const index = useData("cy-index", () => data.countyYearIndex());
  const counties = useData("counties", () => data.counties());
  const geo = useData("geo", () => loadGeo());
  if (index.state === "error" || counties.state === "error" || geo.state === "error") {
    const e = [index, counties, geo].find((x) => x.state === "error");
    return (
      <>
        <h1>Map</h1>
        <p role="alert">The map data could not be loaded{e?.state === "error" ? `: ${e.error.message}` : ""}.</p>
      </>
    );
  }
  if (index.state !== "ready" || counties.state !== "ready" || geo.state !== "ready") {
    return (
      <>
        <h1>Map</h1>
        <p className="note">Loading the map…</p>
      </>
    );
  }
  return <MapView index={index.value} counties={counties.value} geo={geo.value} />;
}

function MapView({
  index,
  counties,
  geo,
}: {
  index: Parameters<typeof mapYears>[0];
  counties: Counties;
  geo: Awaited<ReturnType<typeof loadGeo>>;
}) {
  const [params, setParams] = useSearchParams();
  const years = useMemo(() => mapYears(index), [index]);
  const year = parseYear(params.get("year"), years.min, years.max, years.dflt);
  const metric: MetricKey = isMetric(params.get("metric")) ? (params.get("metric") as MetricKey) : DEFAULT_METRIC;
  const county = isFips(params.get("county")) ? params.get("county") : null;
  const [playing, setPlaying] = useState(false);
  const ids = { metric: useId(), year: useId(), top: useId(), terr: useId() };

  const update = useCallback(
    (patch: Record<string, string | null>) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          for (const [k, v] of Object.entries(patch)) {
            if (v == null) n.delete(k);
            else n.set(k, v);
          }
          return n;
        },
        { replace: true, preventScrollReset: true },
      ),
    [setParams],
  );

  const cy = useData(`cy-${year}`, () =>
    years.available.has(year) ? data.countyYear(year) : Promise.resolve(null),
  );
  // Prefetch the neighbouring years (cached by the client).
  useEffect(() => {
    for (const y of [year - 1, year + 1]) {
      if (years.available.has(y)) data.countyYear(y).catch(() => undefined);
    }
  }, [year, years]);

  // Play: advance one year per tick, stop at the last year; wait for the current year to load.
  const loaded = cy.state !== "loading";
  useEffect(() => {
    if (!playing || !loaded || year >= years.max) return;
    const t = setTimeout(() => {
      update({ year: String(year + 1) });
      if (year + 1 >= years.max) setPlaying(false);
    }, PLAY_MS);
    return () => clearTimeout(t);
  }, [playing, loaded, year, years.max, update]);

  const rows = useMemo(
    () => (cy.state === "ready" && cy.value ? countyYearRecords(cy.value) : []),
    [cy],
  );
  const byFips = useMemo(() => new Map(rows.map((r) => [r.fips5, r])), [rows]);
  const bins = useMemo(() => binsFor(index, metric), [index, metric]);
  const share = isShare(metric);
  const meta = METRICS.find((m) => m.key === metric)!;

  const fill = useCallback((f: string): FillToken => {
    const x = fillOf(byFips.get(f), metric, bins);
    return x.kind === "bin" ? `seq-${x.bin}` : x.kind;
  }, [byFips, metric, bins]);
  const hatch = useCallback((f: string) => !!byFips.get(f)?.in_designation_gap, [byFips]);
  const describe = useCallback((f: string) => {
    const c = countyLabel(counties, f);
    const r = byFips.get(f);
    const v = r ? `${meta.label}: ${formatMetric(metricValue(r, metric), metric)}; ${formatCount(r.claims)} claims` : "no claims";
    return `${c.name}, ${stateName(c.state)}: ${v}${r?.in_designation_gap ? "; designation gap" : ""}.`;
  }, [counties, byFips, meta, metric]);
  const tooltip = useCallback(
    (f: string) => <CountyDetails r={byFips.get(f)} fips={f} counties={counties} year={year} />,
    [byFips, counties, year],
  );

  const top = useMemo(() => topCounties(rows, metric, 20), [rows, metric]);
  const offMap = useMemo(
    () =>
      rows
        .filter((r) => r.claims > 0 && (!MAPPED_STATES.has(r.fips5.slice(0, 2)) || !geo.byFips.has(r.fips5)))
        .sort((a, b) => b.claims - a.claims),
    [rows, geo],
  );
  const early = year < RELIABLE_FROM;
  const span = years.max - years.min;

  return (
    <>
      <h1>Map: flood claims by county and year</h1>
      <p className="lead">
        Where NFIP flood claims fell outside a declared flood disaster, county by county, for each
        year of loss. The color scale is the same for every year, so the slider compares like with
        like.
      </p>

      <div className="controls map-controls">
        <span>
          <label htmlFor={ids.metric}>Show</label>{" "}
          <select id={ids.metric} value={metric} onChange={(e) => update({ metric: e.target.value === DEFAULT_METRIC ? null : e.target.value })}>
            {METRICS.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </span>
        <div className="year-control">
          <label htmlFor={ids.year}>
            Year of loss: <strong>{year}</strong>
            {year === years.max && " (to date)"}
            {early && <span className="badge-warn"> less reliable</span>}
          </label>
          <div className="year-row">
            <button
              type="button"
              className="play"
              aria-pressed={playing}
              onClick={() => {
                if (!playing && year >= years.max) update({ year: String(years.min) });
                setPlaying(!playing);
              }}
            >
              {playing ? "Pause" : "Play"}
            </button>
            <div className="year-slider">
              <input
                id={ids.year}
                type="range"
                min={years.min}
                max={years.max}
                step={1}
                value={year}
                aria-valuetext={`${year}${early ? ", before 1986, less reliable" : ""}`}
                onChange={(e) => {
                  setPlaying(false);
                  update({ year: e.target.value });
                }}
              />
              <div className="year-scale" aria-hidden="true">
                <span className="early" style={{ width: `${(100 * (RELIABLE_FROM - years.min)) / span}%` }}>
                  {years.min}
                </span>
                <span className="late">{years.max}</span>
              </div>
              <p className="year-key" aria-hidden="true">
                <span className="dash" /> {years.min}–{RELIABLE_FROM - 1}: less reliable
              </p>
            </div>
          </div>
        </div>
      </div>
      {early && (
        <p className="note warn">
          Loss years before 1986 are less reliable: FEMA's early records often give a flood
          declaration's incident period as a single day, so many claims of these years look
          “outside” for that reason alone (<Link to="/methodology#cutoff">Methodology §6</Link>).
        </p>
      )}

      {year === years.max && <OpenYearNote year={year} rows={rows} />}
      <MapLegend
        title={
          share
            ? `${meta.label}, ${year} (% of the county's claims that year; fixed 0–100% scale)`
            : `${meta.label}, ${year} (${meta.unit}; same scale for all years)`
        }
        bins={bins.labels}
        few={`Fewer than ${MIN_MAP_CLAIMS} claims${share ? " (no share shown)" : ""}`}
        gap
      />
      <figure className="map-figure">
        {cy.state === "error" ? (
          <p role="alert">The data for {year} could not be loaded: {cy.error.message}</p>
        ) : (
          <CountyMap
            geo={geo}
            fill={fill}
            hatch={hatch}
            label={`County map of ${meta.label.toLowerCase()} in ${year}`}
            describe={describe}
            tooltip={tooltip}
            selected={county}
            onSelect={(f) => update({ county: f })}
            version={`${year}-${metric}-${rows.length}`}
          />
        )}
        <figcaption>
          Counties with claims in {year}, by {meta.label.toLowerCase()}. Grey: fewer than{" "}
          {MIN_MAP_CLAIMS} claims that year. Hatched: the county was in a designation gap. Hover,
          tap, or focus the map and use the arrow keys for details. Puerto Rico and the other
          territories are listed below the map.
          {cy.state === "loading" && " Loading…"}
        </figcaption>
      </figure>

      {county && (
        <section className="county-panel" aria-labelledby="county-panel-h">
          <h2 id="county-panel-h" className="visually-hidden">
            Selected county
          </h2>
          <CountyDetails r={byFips.get(county)} fips={county} counties={counties} year={year} />
          <p>
            <button type="button" className="more" onClick={() => update({ county: null })}>
              Clear selection
            </button>
          </p>
        </section>
      )}

      {offMap.length > 0 && (
        <>
          <h2 id={ids.terr}>Not on the map: territories, {year}</h2>
          <div className="table-scroll" role="region" aria-labelledby={ids.terr} tabIndex={0}>
            <table className="ranges">
              <thead>
                <tr>
                  <th scope="col">Area</th>
                  <th scope="col" className="num">Claims</th>
                  <th scope="col" className="num">Outside (lower–upper)</th>
                  <th scope="col" className="num">$ outside (lower–upper)</th>
                </tr>
              </thead>
              <tbody>
                {offMap.map((r) => {
                  const c = countyLabel(counties, r.fips5);
                  const s = shares(r);
                  return (
                    <tr key={r.fips5} className={r.claims < MIN_MAP_CLAIMS ? "small-cell" : undefined}>
                      <th scope="row">
                        {c.name}, {stateName(c.state)}
                        {r.claims < MIN_MAP_CLAIMS && <span className="visually-hidden"> (fewer than {MIN_MAP_CLAIMS} claims)</span>}
                      </th>
                      <td className="num">{formatCount(r.claims)}</td>
                      <td className="num">{formatPctRange(s.lower, s.upper)}</td>
                      <td className="num">
                        {formatUSDRange(r.paid_outside_undeclared, r.paid_outside_undeclared + r.paid_outside_state_declared)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2 id={ids.top}>
        Top 20 counties, {year}: {meta.label.toLowerCase()}
      </h2>
      {share && (
        <p className="note">
          Only counties with at least {MIN_SHARE_TOP_CLAIMS} claims in {year}: a share of a handful
          of claims says little. Equal shares are ordered by the number of claims outside.
        </p>
      )}
      {top.length === 0 ? (
        <p>No county has {meta.label.toLowerCase()} above zero in {year}.</p>
      ) : (
        <div className="table-scroll" role="region" aria-labelledby={ids.top} tabIndex={0}>
          <table className="ranges">
            <thead>
              <tr>
                <th scope="col" className="num">#</th>
                <th scope="col">County</th>
                <th scope="col" className="num">{meta.short}</th>
                <th scope="col" className="num">Claims</th>
                <th scope="col" className="num">{share ? "Claims outside (lower–upper)" : "Outside (lower–upper)"}</th>
              </tr>
            </thead>
            <tbody>
              {top.map((r, i) => {
                const c = countyLabel(counties, r.fips5);
                const s = shares(r);
                return (
                  <tr key={r.fips5} className={r.claims < MIN_MAP_CLAIMS ? "small-cell" : undefined}>
                    <td className="num">{i + 1}</td>
                    <th scope="row">
                      <button
                        type="button"
                        className="link-button"
                        aria-pressed={county === r.fips5}
                        onClick={() => update({ county: county === r.fips5 ? null : r.fips5 })}
                      >
                        {c.name}, {c.state}
                      </button>
                      {r.in_designation_gap && <span className="flag"> gap</span>}
                      {r.claims < MIN_MAP_CLAIMS && <span className="visually-hidden"> (fewer than {MIN_MAP_CLAIMS} claims)</span>}
                    </th>
                    <td className="num">{formatMetric(metricValue(r, metric), metric)}</td>
                    <td className="num">{formatCount(r.claims)}</td>
                    <td className="num">
                      {share
                        ? formatCountRange(r.outside_undeclared, r.outside_undeclared + r.outside_state_declared)
                        : formatPctRange(s.lower, s.upper)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="note">
        Lower bound: claims with no flood declaration active anywhere in the state. Upper bound:
        also claims in a county that was not designated while a flood declaration was active
        elsewhere in the state. “gap”: the county was in a designation gap. Selecting a county
        outlines it on the map and keeps its details open. Dollars are nominal.{" "}
        <Link to="/methodology">How the figures are made</Link>.
      </p>
    </>
  );
}
