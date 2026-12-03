import { useCallback, useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ShowMore, SortTh } from "../components/SortTh";
import { nextSort, type Dir } from "../lib/sort";
import { data } from "../data/client";
import { useData } from "../data/useData";
import {
  TYPE_LABEL,
  disasterRecords,
  filterDisasters,
  relevanceLabel,
  sortDisasters,
  type DisasterSort,
} from "../lib/disasters";
import { formatCount, formatUSDCompact } from "../lib/format";
import { usePageMeta } from "../lib/site";
import { stateName } from "../lib/states";

const PAGE = 50;
const SORTS: DisasterSort[] = ["claims", "total_paid", "declaration_date", "disaster_number"];

export function DisastersPage() {
  usePageMeta({
    title: "Disasters",
    description:
      "FEMA flood disaster declarations with the NFIP claims and dollars matched to each, searchable by number, title and state, and why each counts as a flood disaster.",
  });
  const idx = useData("disasters-index", () => data.disastersIndex());
  const [params, setParams] = useSearchParams();
  const ids = { q: useId(), state: useId(), type: useId(), year: useId(), cap: useId() };
  const [shown, setShown] = useState(PAGE);

  const q = params.get("q") ?? "";
  const state = params.get("state") ?? "";
  const type = (["DR", "EM"].includes(params.get("type") ?? "") ? params.get("type") : "") as "" | "DR" | "EM";
  const year = Number(params.get("year")) || null;
  const sk = params.get("sort") as DisasterSort | null;
  const sort: { key: DisasterSort; dir: Dir } = {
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

  const all = useMemo(() => (idx.state === "ready" ? disasterRecords(idx.value) : []), [idx]);
  const withClaims = useMemo(() => all.filter((d) => d.claims > 0), [all]);
  const states = useMemo(() => [...new Set(withClaims.map((d) => d.state_code))].sort((a, b) => stateName(a).localeCompare(stateName(b))), [withClaims]);
  const yearsList = useMemo(() => [...new Set(withClaims.map((d) => Number(d.declaration_date.slice(0, 4))))].sort((a, b) => b - a), [withClaims]);
  const rows = useMemo(
    () => sortDisasters(filterDisasters(all, { q, state, type, year }), sort.key, sort.dir),
    [all, q, state, type, year, sort.key, sort.dir],
  );

  if (idx.state === "error") return <><h1>Disasters</h1><p role="alert">The declarations could not be loaded: {idx.error.message}</p></>;
  if (idx.state === "loading") return <><h1>Disasters</h1><p className="note">Loading…</p></>;

  const onSort = (k: DisasterSort) => {
    const s = nextSort(sort, k);
    update({ sort: s.key === "claims" ? null : s.key, dir: s.dir === "desc" ? null : "asc" });
  };
  const sortName: Record<DisasterSort, string> = {
    claims: "matched claims", total_paid: "dollars paid", declaration_date: "declaration date", disaster_number: "number",
  };

  return (
    <>
      <h1>Flood disaster declarations</h1>
      <p className="lead">
        The {formatCount(withClaims.length)} flood-related FEMA disaster declarations with at least
        one matched NFIP claim, of {formatCount(all.length)} that count as flood disasters (
        <Link to="/methodology#flood-relevant">which declarations count</Link>).
      </p>
      <form className="controls" role="search" onSubmit={(e) => e.preventDefault()}>
        <span>
          <label htmlFor={ids.q}>Search</label>{" "}
          <input id={ids.q} type="search" value={q} placeholder="number, title or state" onChange={(e) => update({ q: e.target.value })} />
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
        <span>
          <label htmlFor={ids.type}>Type</label>{" "}
          <select id={ids.type} value={type} onChange={(e) => update({ type: e.target.value })}>
            <option value="">DR and EM</option>
            <option value="DR">Major disaster (DR)</option>
            <option value="EM">Emergency (EM)</option>
          </select>
        </span>
        <span>
          <label htmlFor={ids.year}>Declared in</label>{" "}
          <select id={ids.year} value={year ?? ""} onChange={(e) => update({ year: e.target.value })}>
            <option value="">Any year</option>
            {yearsList.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </span>
      </form>
      <p aria-live="polite" className="note">
        {formatCount(rows.length)} {rows.length === 1 ? "declaration" : "declarations"} match.
      </p>
      {rows.length > 0 && (
        <div className="table-scroll" role="region" aria-labelledby={ids.cap} tabIndex={0}>
          <table className="ranges">
            <caption id={ids.cap}>
              Flood disaster declarations with matched claims, sorted by {sortName[sort.key]} ({sort.dir === "asc" ? "ascending" : "descending"}).
            </caption>
            <thead>
              <tr>
                <SortTh k="disaster_number" label="Declaration" sort={sort} onSort={onSort} />
                <th scope="col">Title and state</th>
                <SortTh k="declaration_date" label="Declared" sort={sort} onSort={onSort} />
                <SortTh k="claims" label="Matched claims" sort={sort} onSort={onSort} numeric />
                <SortTh k="total_paid" label="Paid" sort={sort} onSort={onSort} numeric />
                <th scope="col">Why it counts</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((d) => (
                <tr key={d.disaster_number}>
                  <th scope="row">
                    <Link to={`/disasters/${d.disaster_number}`} className="nowrap">{d.declaration_string}</Link>
                    <span className="visually-hidden">, {TYPE_LABEL[d.declaration_type]}</span>
                  </th>
                  <td>
                    {d.title}
                    <br />
                    <span className="note">{stateName(d.state_code)}</span>
                  </td>
                  <td className="nowrap">{d.declaration_date}</td>
                  <td className="num">{formatCount(d.claims)}</td>
                  <td className="num">{formatUSDCompact(d.total_paid)}</td>
                  <td className="small-text">{relevanceLabel(d)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ShowMore shown={Math.min(shown, rows.length)} total={rows.length} step={PAGE} onMore={() => setShown((s) => s + PAGE)} />
      <p className="note">
        Matched claims: NFIP claims in a county the declaration designates, with a loss date in its
        incident period. Dollars are nominal and gross. DR = major disaster, EM = emergency.
      </p>
    </>
  );
}
