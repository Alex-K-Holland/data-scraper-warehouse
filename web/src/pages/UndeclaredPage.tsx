import { useCallback, useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ShowMore, SortTh } from "../components/SortTh";
import { EventCounty } from "../components/EventCounty";
import { nextSort, type Dir } from "../lib/sort";
import { data } from "../data/client";
import { useData } from "../data/useData";
import { disasterRecords, type DisasterRec } from "../lib/disasters";
import { eventRecords, filterEvents, formatGap, gapSide, sortEvents, type EventSort } from "../lib/events";
import { formatCount, formatUSD, formatUSDCompact } from "../lib/format";
import { usePageMeta } from "../lib/site";
import { stateName } from "../lib/states";

const PAGE = 50;
const SORTS: EventSort[] = ["claims", "paid", "avg_paid", "loss_date", "gap_days"];

export function UndeclaredPage() {
  usePageMeta({
    title: "Undeclared floods",
    description:
      "Local floods FEMA never declared: days with at least ten NFIP flood claims in one county and no declared flood disaster in the state, with the nearest county declaration.",
  });
  const ev = useData("events", () => data.events());
  const counties = useData("counties", () => data.counties());
  const idx = useData("disasters-index", () => data.disastersIndex());
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState(PAGE);
  const ids = { sd: useId(), early: useId(), state: useId(), cap: useId() };

  const includeStateDeclared = params.get("declared") === "1";
  const includeEarly = params.get("early") === "1";
  const state = params.get("state") ?? "";
  const sk = params.get("sort") as EventSort | null;
  const sort: { key: EventSort; dir: Dir } = {
    key: sk && SORTS.includes(sk) ? sk : "claims",
    dir: params.get("dir") === "asc" ? "asc" : "desc",
  };
  const update = useCallback(
    (patch: Record<string, string | null>) => {
      setShown(PAGE);
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          for (const [k, v] of Object.entries(patch)) {
            if (!v) n.delete(k);
            else n.set(k, v);
          }
          return n;
        },
        { replace: true, preventScrollReset: true },
      );
    },
    [setParams],
  );

  const all = useMemo(() => (ev.state === "ready" ? eventRecords(ev.value) : []), [ev]);
  const decl = useMemo(
    () => new Map<number, DisasterRec>(idx.state === "ready" ? disasterRecords(idx.value).map((d) => [d.disaster_number, d]) : []),
    [idx],
  );
  const stateOf = useCallback(
    (f: string) => (counties.state === "ready" ? (counties.value.counties[f]?.[1] ?? "") : ""),
    [counties],
  );
  const states = useMemo(() => [...new Set(all.map((e) => stateOf(e.fips5)))].filter(Boolean).sort((a, b) => stateName(a).localeCompare(stateName(b))), [all, stateOf]);
  const rows = useMemo(
    () => sortEvents(filterEvents(all, { includeStateDeclared, includeEarly, state }, stateOf), sort.key, sort.dir),
    [all, includeStateDeclared, includeEarly, state, stateOf, sort.key, sort.dir],
  );

  if (ev.state === "error" || counties.state === "error") {
    const e = ev.state === "error" ? ev.error : counties.state === "error" ? counties.error : null;
    return <><h1>Undeclared floods</h1><p role="alert">The events could not be loaded: {e?.message}</p></>;
  }
  if (ev.state === "loading" || counties.state === "loading") return <><h1>Undeclared floods</h1><p className="note">Loading…</p></>;

  const onSort = (k: EventSort) => {
    const s = nextSort(sort, k);
    update({ sort: s.key === "claims" ? null : s.key, dir: s.dir === "desc" ? null : "asc" });
  };
  const sortName: Record<EventSort, string> = {
    claims: "claims", paid: "dollars paid", avg_paid: "average paid", loss_date: "date", gap_days: "days to the nearest declaration",
  };
  const totalClaims = rows.reduce((s, e) => s + e.claims, 0);

  return (
    <>
      <h1>Undeclared floods</h1>
      <div className="how-to-read">
        <h2>What is listed here</h2>
        <ul>
          <li>
            An <strong>event</strong> is a day on which at least ten NFIP flood claims in one county
            fell outside every declared flood disaster: one county, one date of loss, ten or more
            claims.
          </li>
          <li>
            By default the list shows only the <strong>lower bound</strong>: no flood declaration
            was active anywhere in the state that day, and losses from 1986 on, when FEMA's dates
            are reliable. The toggles add events in counties that were not designated while a
            declaration was active elsewhere in the state, and earlier years.
          </li>
          <li>
            <strong>Treat events flagged “designation gap” with caution.</strong> FEMA has no
            designation record at all for the county for ten years or more around the date, so the
            event may be a gap in FEMA's records rather than an undeclared flood. Orleans Parish,
            Louisiana, has no record from 1978 to September 1998: the May 1995 flood (
            <Link to="/disasters/1049" className="nowrap">DR-1049</Link>) designates the neighbouring parishes but not
            Orleans (<Link to="/methodology#gaps">designation gaps</Link>).
          </li>
        </ul>
      </div>

      <div className="controls">
        <span className="check">
          <input id={ids.sd} type="checkbox" checked={includeStateDeclared} onChange={(e) => update({ declared: e.target.checked ? "1" : null })} />
          <label htmlFor={ids.sd}>Include “declared elsewhere in the state” (upper bound)</label>
        </span>
        <span className="check">
          <input id={ids.early} type="checkbox" checked={includeEarly} onChange={(e) => update({ early: e.target.checked ? "1" : null })} />
          <label htmlFor={ids.early}>Include losses before 1986 (less reliable)</label>
        </span>
        <span>
          <label htmlFor={ids.state}>State</label>{" "}
          <select id={ids.state} value={state} onChange={(e) => update({ state: e.target.value })}>
            <option value="">All</option>
            {states.map((s) => (
              <option key={s} value={s}>{stateName(s)}</option>
            ))}
          </select>
        </span>
      </div>
      <p aria-live="polite" className="note">
        {formatCount(rows.length)} {rows.length === 1 ? "event" : "events"}, {formatCount(totalClaims)} claims.
      </p>

      {rows.length > 0 && (
        <div className="table-scroll" role="region" aria-labelledby={ids.cap} tabIndex={0}>
          <table className="ranges events">
            <caption id={ids.cap}>
              Undeclared flood events, sorted by {sortName[sort.key]} ({sort.dir === "asc" ? "ascending" : "descending"}).
            </caption>
            <thead>
              <tr>
                <th scope="col">County</th>
                <SortTh k="loss_date" label="Date" sort={sort} onSort={onSort} />
                <SortTh k="claims" label="Claims" sort={sort} onSort={onSort} numeric />
                <SortTh k="paid" label="Paid" sort={sort} onSort={onSort} numeric />
                <SortTh k="avg_paid" label="Average" sort={sort} onSort={onSort} numeric />
                <th scope="col">Nearest flood declaration in the county</th>
                <SortTh k="gap_days" label="Days to nearest declaration" sort={sort} onSort={onSort} numeric />
                {includeStateDeclared && <th scope="col">Declared elsewhere in the state</th>}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((e) => {
                const near = e.nearest_disaster_number != null ? decl.get(e.nearest_disaster_number) : undefined;
                return (
                  <tr key={`${e.fips5}-${e.loss_date}`}>
                    <th scope="row">
                      <EventCounty e={e} counties={counties.value} />
                    </th>
                    <td className="nowrap">{e.loss_date}</td>
                    <td className="num">{formatCount(e.claims)}</td>
                    <td className="num">{formatUSDCompact(e.paid)}</td>
                    <td className="num">{formatUSD(e.avg_paid)}</td>
                    <td>
                      {e.nearest_disaster_number != null ? (
                        <>
                          <Link to={`/disasters/${e.nearest_disaster_number}`} className="nowrap">
                            {near?.declaration_string ?? `#${e.nearest_disaster_number}`}
                          </Link>{" "}
                          <span className="small-text">{e.nearest_title}</span>
                        </>
                      ) : (
                        <span className="note">none</span>
                      )}
                    </td>
                    <td className="num">{formatGap(e.gap_days, gapSide(e, near))}</td>
                    {includeStateDeclared && (
                      <td className="small-text">
                        {e.match_status === "outside_state_declared" ? (
                          e.state_disaster_number != null ? (
                            <Link to={`/disasters/${e.state_disaster_number}`} className="nowrap">
                              {decl.get(e.state_disaster_number)?.declaration_string ?? `#${e.state_disaster_number}`}
                            </Link>
                          ) : (
                            "yes"
                          )
                        ) : (
                          <span className="note">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ShowMore shown={Math.min(shown, rows.length)} total={rows.length} step={PAGE} onMore={() => setShown((s) => s + PAGE)} />
      <p className="note">
        Days to nearest declaration: days between the date of loss and the incident period of the
        nearest flood declaration that designates the county, and whether the loss came before or
        after it. “designation gap”: FEMA has no designation record for the county for ten years
        or more around the date (treat with caution); “before 1986”: less reliable dates. Dollars
        are nominal and gross. County links open the map at that year.
      </p>
    </>
  );
}
