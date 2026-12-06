import { Fragment, lazy, Suspense, useMemo } from "react";
import { Link } from "react-router";
import { LagSentence } from "../components/DeclarationLag";
import { StateTable } from "../components/StateTable";
import { useTitle } from "../lib/site";
import { data } from "../data/client";
import type { Headline } from "../data/types";
import { useData } from "../data/useData";
import {
  formatCount,
  formatPct,
  formatPctRange,
  formatPeriod,
  formatUSDCompact,
} from "../lib/format";
import { headlinePeriods, headlineRecords, lead, periodRanges } from "../lib/headline";

// Plot + d3 are most of the bundle: load them after the text and tables.
const PeriodChart = lazy(() =>
  import("../components/PeriodChart").then((m) => ({ default: m.PeriodChart })),
);

export function Home() {
  useTitle("");
  const h = useData("headline", () => data.headline());
  return (
    <>
      <h1>NFIP flood claims outside declared flood disasters</h1>
      {h.state === "loading" && <p aria-live="polite">Loading the data…</p>}
      {h.state === "error" && (
        <p role="alert">The data could not be loaded ({h.error.message}). Please try again later.</p>
      )}
      {h.state === "ready" && <HeadlineView h={h.value} />}
    </>
  );
}

/** Wraps only between words, never at the en dash inside "1986–89". */
function KeepWords({ text }: { text: string }) {
  // The space stays outside the nowrap spans, so the label can still wrap between words.
  // Spaces inside parentheses don't split: "(to date)" stays together.
  return text.split(/ (?![^(]*\))/).map((w, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      <span className="nowrap">{w}</span>
    </Fragment>
  ));
}

function HeadlineView({ h }: { h: Headline }) {
  const recs = useMemo(() => headlineRecords(h), [h]);
  const l = useMemo(() => lead(recs), [recs]);
  const hp = useMemo(() => headlinePeriods(h), [h]);
  const periods = hp.periods;
  const ranges = useMemo(() => periodRanges(recs, periods), [recs, periods]);
  const chartPeriods = useMemo(() => periods.filter((p) => p !== "ALL"), [periods]);
  const dollarsBelowClaims = useMemo(() => {
    const by = (m: string) => ranges.filter((r) => r.measure === m);
    const c = by("Claims");
    const d = by("Dollars");
    return c.length > 0 && c.every((x, i) => (d[i]?.upper ?? Infinity) < (x.lower ?? -Infinity));
  }, [ranges]);

  return (
    <>
      <p className="lead">
        Of the {formatCount(l.placed)} National Flood Insurance Program claims for losses since
        1986 that can be placed in a county, between <strong>{formatPct(l.claimsLower)}</strong>{" "}
        and <strong>{formatPct(l.claimsUpper)}</strong> were for losses outside any federally
        declared flood disaster covering that county. Of the {formatUSDCompact(l.paidPlaced)} paid
        on those claims (in nominal dollars), between <strong>{formatPct(l.paidLower)}</strong>{" "}
        and <strong>{formatPct(l.paidUpper)}</strong> went to claims outside a declared flood
        disaster.
      </p>

      <aside className="how-to-read" aria-labelledby="how-to-read">
        <h2 id="how-to-read">How to read this</h2>
        <ul>
          <li>
            <strong>Lower bound:</strong> claims for losses on a day when no flood-related
            disaster or emergency declaration was in effect anywhere in the state.
          </li>
          <li>
            <strong>Upper bound:</strong> adds claims for losses on a day when such a declaration
            was in effect elsewhere in the state, but did not designate the claim's county. Some
            of these reflect gaps in FEMA's designation records rather than undesignated counties,
            so the true share lies between the two.
          </li>
          <li>
            <strong>Since 1986:</strong> FEMA's records before 1986 often give an incident start
            date that cannot contain the flood, so losses before 1986 are left out of these
            figures.
          </li>
          {hp.open && (
            <li>
              <strong>The {formatPeriod(hp.open)} are provisional (to date):</strong>{" "}
              <LagSentence subject="claims" /> Until then they count as outside, so the{" "}
              {formatPeriod(hp.open)} shares may still fall.
            </li>
          )}
          <li>
            <strong>Dollars</strong> are amounts paid (building, contents and Increased Cost of
            Compliance), not adjusted for inflation. {formatCount(l.noCounty)} claims (
            {formatPct(l.pctNoCounty)}) have no county and are excluded from the shares and the totals
            above.
          </li>
        </ul>
        <p>
          <Link to="/methodology">Full methodology</Link>
        </p>
      </aside>

      <section aria-labelledby="by-period">
        <h2 id="by-period">By period of loss</h2>
        <figure className="chart" aria-labelledby="by-period-caption">
          <figcaption id="by-period-caption">
            Share of claims and of dollars paid outside declared flood disasters, lower to upper
            bound, for each period of loss.
          </figcaption>
          <ul className="legend" aria-label="Legend">
            <li>
              <span className="swatch swatch-1" aria-hidden="true" /> Claims
            </li>
            <li>
              <span className="swatch swatch-2" aria-hidden="true" /> Dollars paid
            </li>
            <li>
              <span className="dot-hollow" aria-hidden="true" /> lower bound
            </li>
            <li>
              <span className="dot-filled" aria-hidden="true" /> upper bound
            </li>
          </ul>
          <Suspense fallback={<p className="note">Loading the chart…</p>}>
            <PeriodChart data={ranges} periods={chartPeriods} open={hp.open} />
          </Suspense>
        </figure>
        <div className="table-scroll" role="region" aria-labelledby="period-table-caption" tabIndex={0}>
          <table className="compact ranges">
            <caption id="period-table-caption">The chart's data: shares by period of loss</caption>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col" className="num">
                  Claims outside (lower–upper)
                </th>
                <th scope="col" className="num">
                  Dollars outside (lower–upper)
                </th>
                <th scope="col" className="num">
                  Claims
                </th>
              </tr>
            </thead>
            <tbody>
              {periods.map((p) => {
                const r = recs.find((x) => x.state === "ALL" && x.period === p);
                if (!r) return null;
                return (
                  <tr key={p} className={p === "ALL" ? "total" : undefined}>
                    <th scope="row">
                      <KeepWords text={formatPeriod(p, { all: `All years, ${hp.allRange}`, open: hp.open })} />
                    </th>
                    <td className="num">
                      {formatPctRange(r.pct_outside_lower_claims, r.pct_outside_upper_claims)}
                    </td>
                    <td className="num">
                      {formatPctRange(r.pct_outside_lower_paid, r.pct_outside_upper_paid)}
                    </td>
                    <td className="num">{formatCount(r.claims)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {dollarsBelowClaims && (
          <p className="note">
            In every period the share of dollars is lower than the share of claims: claims outside
            declared disasters are, on average, smaller.
          </p>
        )}
      </section>

      <section aria-labelledby="by-state">
        <h2 id="by-state">By state</h2>
        <StateTable recs={recs} periods={periods} open={hp.open} allRange={hp.allRange} />
      </section>
    </>
  );
}
