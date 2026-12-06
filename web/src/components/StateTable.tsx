import { useId, useMemo, useState } from "react";
import { formatCount, formatPctRange, formatPeriod } from "../lib/format";
import { MIN_STATE_CLAIMS, stateRows, type HeadlineRecord, type SortKey } from "../lib/headline";
import { stateName } from "../lib/states";

interface Col {
  key: SortKey;
  label: string;
  /** How the caption names the sort. */
  sortLabel: string;
  numeric: boolean;
}

// The two range columns sort by their lower bound.
const COLS: Col[] = [
  { key: "state", label: "State or territory", sortLabel: "name", numeric: false },
  { key: "claims", label: "Claims", sortLabel: "claims", numeric: true },
  {
    key: "pct_outside_lower_claims",
    label: "Claims outside (lower–upper)",
    sortLabel: "lower bound of claims outside",
    numeric: true,
  },
  {
    key: "pct_outside_lower_paid",
    label: "Dollars outside (lower–upper)",
    sortLabel: "lower bound of dollars outside",
    numeric: true,
  },
];

export function StateTable({
  recs,
  periods,
  open,
  allRange,
}: {
  recs: HeadlineRecord[];
  periods: string[];
  /** The open period ("to date") and "1986–2026", from headlinePeriods. */
  open?: string;
  allRange: string;
}) {
  const [period, setPeriod] = useState("ALL");
  const [hideSmall, setHideSmall] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "pct_outside_lower_claims",
    dir: "desc",
  });
  const minClaims = hideSmall ? MIN_STATE_CLAIMS : 0;
  const rows = useMemo(
    () => stateRows(recs, period, sort.key, sort.dir, minClaims),
    [recs, period, sort, minClaims],
  );
  const hidden = useMemo(
    () => recs.filter((r) => r.period === period && r.state !== "ALL" && r.claims < minClaims).length,
    [recs, period, minClaims],
  );
  const selectId = useId();
  const toggleId = useId();
  const captionId = useId();
  const small = rows.filter((r) => r.is_small_cell).length;

  const toggle = (key: SortKey) =>
    setSort((s) =>
      s.key === key
        ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "state" ? "asc" : "desc" },
    );

  return (
    <div className="state-table">
      <div className="controls">
        <span>
          <label htmlFor={selectId}>Period of loss</label>{" "}
          <select id={selectId} value={period} onChange={(e) => setPeriod(e.target.value)}>
            {periods.map((p) => (
              <option key={p} value={p}>
                {formatPeriod(p, { all: `All years, ${allRange}`, open })}
              </option>
            ))}
          </select>
        </span>
        <span className="check">
          <input
            id={toggleId}
            type="checkbox"
            checked={hideSmall}
            onChange={(e) => setHideSmall(e.target.checked)}
          />{" "}
          <label htmlFor={toggleId}>
            Hide states and territories with fewer than {formatCount(MIN_STATE_CLAIMS)} claims
          </label>
        </span>
      </div>
      <div className="table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table className="ranges">
          <caption id={captionId}>
            Share of claims and dollars outside declared flood disasters by state,{" "}
            {formatPeriod(period, { all: allRange, open })}. Sorted by{" "}
            {COLS.find((c) => c.key === sort.key)?.sortLabel} (
            {sort.dir === "asc" ? "ascending" : "descending"}).
            {hidden > 0 && (
              <>
                {" "}
                {hidden} {hidden === 1 ? "state or territory" : "states and territories"} with
                fewer than {formatCount(MIN_STATE_CLAIMS)} claims hidden.
              </>
            )}
            {small > 0 && (
              <>
                {" "}
                Greyed rows have fewer than 100 claims ({small} in this period).
              </>
            )}
          </caption>
          <thead>
            <tr>
              {COLS.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className={c.numeric ? "num" : undefined}
                  aria-sort={
                    sort.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"
                  }
                >
                  <button type="button" onClick={() => toggle(c.key)}>
                    {c.label}
                    <span aria-hidden="true" className="sort-mark">
                      {sort.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.state} className={r.is_small_cell ? "small-cell" : undefined}>
                <th scope="row">
                  {stateName(r.state)}
                  {r.is_small_cell && <span className="visually-hidden"> (fewer than 100 claims)</span>}
                </th>
                <td className="num">{formatCount(r.claims)}</td>
                <td className="num">
                  {formatPctRange(r.pct_outside_lower_claims, r.pct_outside_upper_claims)}
                </td>
                <td className="num">
                  {formatPctRange(r.pct_outside_lower_paid, r.pct_outside_upper_paid)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">
        Sorting by a range sorts by its lower bound. Claims counts include claims without a
        county, which are never matched and are excluded from the shares. A dash means there is
        nothing to divide by: no claim in that state and period could be placed in a county, or
        none of them was paid.
      </p>
    </div>
  );
}
