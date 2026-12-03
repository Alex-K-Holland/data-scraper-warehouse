import { useCallback, useId, useMemo } from "react";
import { Link, useParams } from "react-router";
import { CountyMap, type FillToken } from "../components/CountyMap";
import { MapLegend } from "../components/MapLegend";
import { data } from "../data/client";
import { useData } from "../data/useData";
import { binOf, countyLabel, makeBins } from "../lib/countyYear";
import { TYPE_LABEL, disasterCounties, disasterRecords, femaUrl, incidentPeriod, relevanceLabel } from "../lib/disasters";
import { formatCount, formatDate, formatUSD, formatUSDCompact } from "../lib/format";
import { STATE_FIPS, loadGeo } from "../lib/geo";
import { usePageMeta } from "../lib/site";
import { stateName } from "../lib/states";

export function DisasterDetail() {
  const { number } = useParams();
  const n = Number(number);
  const valid = Number.isInteger(n) && n > 0;
  const idx = useData("disasters-index", () => data.disastersIndex());
  const rec = useMemo(
    () => (idx.state === "ready" && valid ? disasterRecords(idx.value).find((d) => d.disaster_number === n) : undefined),
    [idx, n, valid],
  );
  usePageMeta({
    title: rec ? `${rec.declaration_string}: ${rec.title}` : `Declaration ${number ?? ""}`,
    description: rec
      ? `NFIP flood claims matched to FEMA declaration ${rec.declaration_string} (${rec.title}), by county.`
      : undefined,
    // Unknown numbers (and the moment before the index loads) stay out of search indexes.
    noindex: !rec && (idx.state !== "loading" || !valid),
  });
  const file = useData(`disaster-${n}-${rec ? rec.claims : "?"}`, () => (rec && rec.claims > 0 ? data.disaster(n) : Promise.resolve(null)));
  const counties = useData("counties", () => data.counties());
  const geo = useData("geo", () => loadGeo());
  const capId = useId();

  const rows = useMemo(() => (file.state === "ready" && file.value ? disasterCounties(file.value) : []), [file]);
  const byFips = useMemo(() => new Map(rows.map((r) => [r.fips5, r])), [rows]);
  const max = rows.reduce((m, r) => Math.max(m, r.claims), 0);
  const bins = useMemo(() => makeBins(max, false), [max]);
  const stateCodes = useMemo(() => {
    const s = new Set<string>();
    if (rec) s.add(rec.state_code);
    if (counties.state === "ready") for (const r of rows) s.add(counties.value.counties[r.fips5]?.[1] ?? "");
    return [...s].filter((c) => STATE_FIPS[c]).sort();
  }, [rec, rows, counties]);
  const statesShown = useMemo(() => new Set(stateCodes.map((c) => STATE_FIPS[c]!)), [stateCodes]);

  const fill = useCallback((f: string): FillToken => {
    const r = byFips.get(f);
    return r ? `seq-${binOf(r.claims, bins)}` : "none";
  }, [byFips, bins]);
  const describe = useCallback((f: string) => {
    const c = counties.state === "ready" ? countyLabel(counties.value, f) : { name: f, state: "" };
    const r = byFips.get(f);
    return `${c.name}, ${stateName(c.state)}: ${r ? `${formatCount(r.claims)} matched claims, ${formatUSDCompact(r.paid)}` : "no matched claims"}.`;
  }, [counties, byFips]);
  const tooltip = useCallback((f: string) => {
    const c = counties.state === "ready" ? countyLabel(counties.value, f) : { name: f, state: "" };
    const r = byFips.get(f);
    return (
      <>
        <p className="tip-title">{c.name}, {stateName(c.state)}</p>
        {r ? (
          <dl className="tip-dl">
            <dt>Matched claims</dt><dd>{formatCount(r.claims)}</dd>
            <dt>Paid</dt><dd>{formatUSDCompact(r.paid)}</dd>
          </dl>
        ) : (
          <p>No matched claims.</p>
        )}
      </>
    );
  }, [counties, byFips]);

  if (!valid) return <NotADeclaration number={number} />;
  if (idx.state === "error") return <><h1>Declaration {number}</h1><p role="alert">The declarations could not be loaded: {idx.error.message}</p></>;
  if (idx.state === "loading") return <><h1>Declaration {n}</h1><p className="note">Loading…</p></>;
  if (!rec) return <NotADeclaration number={number} />;

  const avg = rec.claims > 0 ? rec.total_paid / rec.claims : null;
  return (
    <>
      <p className="breadcrumb"><Link to="/disasters">All declarations</Link></p>
      <h1>
        <span className="nowrap">{rec.declaration_string}</span>: {rec.title}
      </h1>
      <dl className="facts">
        <dt>Type</dt><dd>{TYPE_LABEL[rec.declaration_type]} ({rec.declaration_type}), incident type {rec.incident_type}</dd>
        <dt>State</dt><dd>{stateName(rec.state_code)}</dd>
        <dt>Incident period</dt><dd>{incidentPeriod(rec)}</dd>
        <dt>Declared</dt><dd>{formatDate(rec.declaration_date)}</dd>
        <dt>Counts as a flood disaster because</dt><dd>{relevanceLabel(rec)}</dd>
        <dt>FEMA page</dt><dd><a href={femaUrl(rec.disaster_number)} rel="noopener noreferrer">fema.gov/disaster/{rec.disaster_number}</a></dd>
      </dl>
      <h2>Matched claims</h2>
      {rec.claims === 0 ? (
        <p>No NFIP claim is matched to this declaration (no claim in a designated county with a loss date in its incident period).</p>
      ) : (
        <>
          <p className="lead">
            {formatCount(rec.claims)} claims in {formatCount(rows.length || null)} {rows.length === 1 ? "county" : "counties"}, {formatUSD(rec.total_paid)} paid
            {avg != null && <> (about {formatUSD(Math.round(avg))} per claim)</>}.
          </p>
          {file.state === "error" && <p role="alert">The county data could not be loaded: {file.error.message}</p>}
          {geo.state === "ready" && statesShown.size > 0 && rows.length > 0 && (
            <>
              <MapLegend title="Matched claims per county" bins={bins.labels.slice(1)} start={1} none="No matched claims" />
              <figure className="map-figure zoomed">
                <CountyMap
                  geo={geo.value}
                  only={statesShown}
                  fill={fill}
                  label={`Map of matched claims per county for ${rec.declaration_string}`}
                  describe={describe}
                  tooltip={tooltip}
                  version={`${n}-${rows.length}`}
                />
                <figcaption>Counties of {stateCodes.map(stateName).join(", ")} shaded by matched claims; the table below lists every county.</figcaption>
              </figure>
            </>
          )}
          {statesShown.size > 0 && (geo.state === "loading" || file.state === "loading") && (
            // Keeps the map's place while the geometry and county data load (no layout shift).
            <div className="map-pending" aria-hidden="true" />
          )}
          {statesShown.size === 0 && <p className="note">{stateName(rec.state_code)} is not on the county map; see the table.</p>}
          {rows.length > 0 && counties.state === "ready" && (
            <div className="table-scroll" role="region" aria-labelledby={capId} tabIndex={0}>
              <table className="compact">
                <caption id={capId}>Matched claims by county, most claims first.</caption>
                <thead>
                  <tr>
                    <th scope="col">County</th>
                    <th scope="col" className="num">Claims</th>
                    <th scope="col" className="num">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const c = countyLabel(counties.value, r.fips5);
                    const y = rec.incident_begin_date?.slice(0, 4);
                    return (
                      <tr key={r.fips5}>
                        <th scope="row">
                          <Link to={`/map?${new URLSearchParams({ ...(y ? { year: y } : {}), metric: "claims", county: r.fips5 })}`}>
                            {c.name}
                          </Link>
                          , {c.state}
                        </th>
                        <td className="num">{formatCount(r.claims)}</td>
                        <td className="num">{formatUSDCompact(r.paid)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <p className="note">
        Only claims matched to this declaration are counted: claims in a designated county with a
        loss date inside the incident period, where no other flood declaration takes precedence
        (<Link to="/methodology#matching">matching rules</Link>). Dollars are nominal and gross.
      </p>
    </>
  );
}

function NotADeclaration({ number }: { number: string | undefined }) {
  return (
    <>
      <h1>Declaration not found</h1>
      <p>
        There is no flood-related declaration number {number}. It may not count as a flood
        disaster (<Link to="/methodology#flood-relevant">which declarations count</Link>).{" "}
        <Link to="/disasters">All flood declarations</Link>.
      </p>
    </>
  );
}
