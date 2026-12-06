import { Link } from "react-router";
import { LagBasis, LagSentence } from "../components/DeclarationLag";
import { AUTHOR, REPO_PUBLIC, REPO_URL, usePageMeta } from "../lib/site";

// Drafted from the project's methodology notes (2026-11-30 snapshot). Figures quoted here are
// fixed text; the live numbers are on the home page.
export function Methodology() {
  usePageMeta({
    title: "Methodology",
    description:
      "How NFIP claims are matched to FEMA flood declarations: which declarations count, the 1986 cutoff, lower and upper bounds, designation gaps and known limitations.",
  });
  return (
    <article className="prose">
      <h1>Methodology</h1>
      <p className="lead">
        This site compares National Flood Insurance Program (NFIP) claims with federal disaster
        declarations to estimate how many flood claims, and how many dollars, fall outside any
        declared flood disaster. This page sets out the rules, the judgment calls behind them, and
        the known limitations.
      </p>

      <nav aria-label="On this page" className="toc">
        <ol>
          <li><a href="#data">Data</a></li>
          <li><a href="#flood-relevant">Which declarations count</a></li>
          <li><a href="#matching">Matching a claim to a declaration</a></li>
          <li><a href="#status">Claim status</a></li>
          <li><a href="#headline">The headline: lower and upper bound</a></li>
          <li><a href="#cutoff">Why the figures start in 1986</a></li>
          <li><a href="#gaps">Designation gaps</a></li>
          <li><a href="#sensitivity">Sensitivity</a></li>
          <li><a href="#presentation">Presentation rules</a></li>
          <li><a href="#limitations">Known limitations</a></li>
          {REPO_PUBLIC && <li><a href="#about">About this site</a></li>}
        </ol>
      </nav>

      <h2 id="data">1. Data</h2>
      <ul>
        <li>
          <strong>Sources:</strong> FEMA OpenFEMA <em>Disaster Declarations Summaries</em> (v2; one
          record per declaration and designated area) and <em>NFIP Claims</em> (v3;
          one record per NFIP claim). Both are loaded nightly; claims are reloaded in full when
          FEMA republishes them.
        </li>
        <li>
          <strong>Payout:</strong> the amount paid on the building, on contents and for Increased
          Cost of Compliance. It is gross (not net of recoveries).
        </li>
        <li>
          <strong>Dollars are nominal:</strong> they are not adjusted for inflation.
        </li>
        <li>
          <strong>Location:</strong> each claim is placed in its county (five-digit FIPS code).
          Claims with no county, or with a state that cannot be resolved, cannot be matched and
          are reported separately as “no county” (about 0.8% of claims since 1986).
        </li>
        <li>
          <strong>Time:</strong> each claim is placed in time by its date of loss.
        </li>
      </ul>

      <h2 id="flood-relevant">2. Which declarations count as flood disasters</h2>
      <p>A declaration counts (“flood-relevant”) when all three hold:</p>
      <ol>
        <li>It is a Major Disaster (DR) or an Emergency (EM). Fire Management (FM) declarations never count.</li>
        <li>
          Its incident type is one of Flood, Hurricane, Severe Storm, Coastal Storm, Tropical
          Storm, Tropical Depression, Typhoon, Dam/Levee Break, Mud/Landslide or Tsunami; <em>or</em>{" "}
          its title names a flood hazard (for example flooding, mudslides, debris flows, storm
          surge, levee or dam failure, tidal or seismic waves, ice jams, snowmelt, coastal storms,
          hurricanes, typhoons or tropical storms).
        </li>
        <li>
          Its title does not describe an evacuation. The 41 host-state evacuation emergencies
          declared after Hurricane Katrina in 2005 are excluded, even though they carry the
          storm's incident type: they had matched claims in states the storm never reached.
        </li>
      </ol>
      <p>Judgment calls:</p>
      <ul>
        <li>“Heavy rain” alone is not treated as a flood term.</li>
        <li>
          Declarations with mixed hazards are included whenever FEMA named flooding, for example
          “Severe Storms, Tornadoes, and Flooding”.
        </li>
        <li>
          Emergency declarations made ahead of a hurricane or tropical storm are kept even when no
          major disaster followed in that state: they are legitimate declarations.
        </li>
        <li>
          Pandemic (COVID-19) declarations are not flood-relevant. Their incident periods run to
          2023 and would otherwise absorb many unrelated flood claims.
        </li>
      </ul>

      <h2 id="matching">3. Matching a claim to a declaration</h2>
      <ul>
        <li>
          A claim matches a flood-relevant declaration that designates the claim's county when
          the date of loss falls within the declaration's incident period, inclusive. Where FEMA
          gives no end date, the period is taken as the start date plus 30 days.
        </li>
        <li>
          If several declarations qualify, a Major Disaster is preferred over an Emergency, then
          the earliest declared, then the lowest disaster number.
        </li>
        <li>
          Statewide designations are not matched to county claims, because statewide records
          also cover tribal areas.
        </li>
      </ul>

      <h2 id="status">4. Claim status</h2>
      <dl>
        <dt>Matched</dt>
        <dd>Covered by a flood-relevant declaration designating the claim's county (section 3).</dd>
        <dt>Outside, declared elsewhere in the state</dt>
        <dd>
          Not matched, but a flood-relevant declaration made in the same state was in effect on the
          date of loss. Either FEMA did not designate the county, or the designation is missing
          from FEMA's records (section 7).
        </dd>
        <dt>Outside, undeclared</dt>
        <dd>No flood-relevant declaration was in effect anywhere in the state on the date of loss.</dd>
        <dt>No county</dt>
        <dd>The claim cannot be placed in a county, so it is neither matched nor outside.</dd>
      </dl>

      <h2 id="headline">5. The headline: lower and upper bound</h2>
      <ul>
        <li>
          <strong>Upper bound</strong> = (outside, declared elsewhere + outside, undeclared) ÷
          (matched + both outside groups).
        </li>
        <li>
          <strong>Lower bound</strong> = outside, undeclared ÷ the same denominator.
        </li>
        <li>
          Both are reported for the number of claims and for dollars paid. Claims with no county
          are excluded from both, and their share is reported separately.
        </li>
        <li>
          Periods are by date of loss: 1986–89, then one per decade (the 1990s, 2000s, 2010s and
          2020s). The latest decade is open: it covers losses to date.
        </li>
      </ul>
      <p>
        Claims outside declared disasters are mostly small: on average about $12,500, against
        about $46,000 for matched claims. That is why the share of dollars is much lower than the
        share of claims, and why both are shown together.
      </p>

      <h2 id="cutoff">6. Why the figures start in 1986</h2>
      <p>
        In FEMA's early records, the incident start date of a flood declaration is often the date
        of the declaration itself, with a zero-day incident period that cannot contain the flood.
        This is the case for 86–100% of flood declarations through 1982 and 26–45% in 1983–85.
        From 1986 the pattern disappears: none of the flood declarations of 1986–91 has it. Later
        years show only occasional same-day declarations (at most 11% in any year, 2.5% of flood
        declarations since 1986), almost all for hurricanes and typhoons declared as the storm
        arrived, with incident periods that run on for days. These are genuine same-day
        declarations, not the early recording practice. Headline figures therefore use losses
        from 1986 on. The 412,760 earlier
        claims (about $2.2 billion) are excluded from the headline and disclosed here; the
        county, year and event data keep every year and flag years before 1986 as less
        reliable.
      </p>

      <h2 id="gaps">7. Designation gaps</h2>
      <p>
        Some counties have long stretches with no FEMA designation record of any kind. A county
        is flagged as having a <em>designation gap</em> when it has at least 1,000 claims and ten
        or more years since 1978 without any designation record; 169 such gaps in 155 counties
        are flagged. The main example is Orleans Parish, Louisiana, which has no designation
        record from 1978 to September 1998: the May 1995 flood (<span className="nowrap">DR-1049</span>) designates the
        neighbouring parishes but not Orleans, so 11,863 Orleans claims from that flood count as
        “outside, declared elsewhere in the state”.
      </p>
      <p>
        Gaps are flagged, not filled: a long gap can also be a quiet decade. This is the main
        reason the site reports a lower and an upper bound.
      </p>

      <h2 id="sensitivity">8. Sensitivity</h2>
      <ul>
        <li>
          Widening every incident period by seven days on each side would lower the upper bound
          by about one percentage point, to about 22.8% of claims and 7.4% of dollars. Most outside claims
          (79%) are more than 90 days from any flood declaration period in their county. The rule
          itself is not changed.
        </li>
        <li>
          Excluding the evacuation declarations moved the national shares by at most 0.04
          percentage points.
        </li>
      </ul>

      <h2 id="presentation">9. Presentation rules</h2>
      <ul>
        <li>State and period cells with fewer than 100 claims are shown greyed out.</li>
        <li>About 62% of Puerto Rico's claims have no county and cannot be placed.</li>
        <li>Where a cell has no outside claims, the outside share is shown as 0%.</li>
        <li>
          “Undeclared flood events” are groups of at least ten outside claims in one county on one
          day. By default the <Link to="/undeclared-floods">list</Link> shows undeclared events
          from 1986 on; events in a designation gap are flagged.
        </li>
        <li>
          The <Link to="/map">map</Link> shows by default all loss years since 1986 together (or
          one of the headline's periods, or a single year), as the share of each county's claims
          outside a declared flood disaster (lower bound; the upper bound is an option) on a fixed
          0–100% scale; claim and dollar counts are options with their own fixed scales. County-years
          with fewer than ten claims are greyed and get no share, county-years in a designation
          gap are hatched, and years before 1986 are marked as less reliable. The latest year is
          incomplete and reads high until declarations and claims catch up (see{" "}
          <a href="#provisional">below</a>). Puerto Rico and the
          other territories are not on the map and are listed in a table below it.
        </li>
        <li>
          The <Link to="/disasters">declarations list</Link> shows flood-related declarations
          with at least one matched claim, and why each counts as a flood disaster (its incident
          type, or a flood hazard named in its title).
        </li>
        <li>The data date in the footer is the last time the warehouse processed FEMA's data.</li>
      </ul>

      <h2 id="limitations">10. Known limitations</h2>
      <ul>
        <li>FEMA's designation records are incomplete for some counties and decades (section 7).</li>
        <li>Early incident dates are unreliable (section 6).</li>
        <li>
          Incident periods are FEMA's administrative periods, not the physical flood event: a claim
          a few days outside a period counts as outside (section 8).
        </li>
        <li>Dollars are nominal and gross.</li>
        <li>Claims without a county cannot be placed.</li>
      </ul>
      <h3 id="provisional">The latest years are provisional</h3>
      <p>
        <LagSentence subject="claims" /> Until a declaration arrives, such claims count as outside,
        so the open period (the latest decade, to date) and especially the latest year read high and may
        fall as FEMA catches up; claims for recent floods also keep arriving for months. The
        figures come from <LagBasis />. Declarations that later add counties keep the original
        declaration date in FEMA's data, so how late counties are added cannot be measured; it adds
        to the lag. The map notes the effect for the latest year and the open period.
      </p>

      {REPO_PUBLIC && (
        <>
          <h2 id="about">11. About this site</h2>
          <p>
            Built by {AUTHOR} as an independent data-engineering project. FEMA's data is loaded
            nightly into a self-hosted PostgreSQL warehouse, modeled and checked there, and
            published as static files to this site (AWS S3 and CloudFront, set up with Terraform).
            The code, the SQL behind every figure and the design notes are on{" "}
            <a href={REPO_URL}>GitHub</a>. It was built with an AI assistant (Claude) under
            written guardrails and human review; how that worked, with examples of what review
            caught, is in{" "}
            <a href={`${REPO_URL}/blob/main/docs/how-it-was-built.md`}>How it was built</a>.
          </p>
        </>
      )}
    </article>
  );
}
