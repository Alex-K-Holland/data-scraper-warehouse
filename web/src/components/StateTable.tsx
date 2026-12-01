import { useId, useMemo, useState } from "react";
import { formatCount, formatPct, formatPeriod } from "../lib/format";
import { stateRows, type HeadlineRecord, type SortKey } from "../lib/headline";
import { stateName } from "../lib/states";

interface Col {
  key: SortKey;
  label: string;
  numeric: boolean;
}

const COLS: Col[] = [
  { key: "state", label: "State or territory", numeric: false },
  { key: "claims", label: "Claims", numeric: true },
  { key: "pct_outside_lower_claims", label: "Claims outside: lower", numeric: true },
  { key: "pct_outside_upper_claims", label: "Claims outside: upper", numeric: true },
  { key: "pct_outside_lower_paid", label: "Dollars outside: lower", numeric: true },
  { key: "pct_outside_upper_paid", label: "Dollars outside: upper", numeric: true },
];

export function StateTable({ recs, periods }: { recs: HeadlineRecord[]; periods: string[] }) {
  const [period, setPeriod] = useState("ALL");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "pct_outside_lower_claims",
    dir: "desc",
  });
  const rows = useMemo(() => stateRows(recs, period, sort.key, sort.dir), [recs, period, sort]);
  const selectId = useId();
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
        <label htmlFor={selectId}>Period of loss</label>
        <select id={selectId} value={period} onChange={(e) => setPeriod(e.target.value)}>
          {periods.map((p) => (
            <option key={p} value={p}>
              {formatPeriod(p, "All years, 1986–2026")}
            </option>
          ))}
        </select>
      </div>
      <div className="table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table>
          <caption id={captionId}>
            Share of claims and dollars outside declared flood disasters by state,{" "}
            {formatPeriod(period, "1986–2026")}. Sorted by{" "}
            {COLS.find((c) => c.key === sort.key)?.label.toLowerCase()} (
            {sort.dir === "asc" ? "ascending" : "descending"}).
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
                <td className="num">{formatPct(r.pct_outside_lower_claims)}</td>
                <td className="num">{formatPct(r.pct_outside_upper_claims)}</td>
                <td className="num">{formatPct(r.pct_outside_lower_paid)}</td>
                <td className="num">{formatPct(r.pct_outside_upper_paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">
        Claims counts include claims without a county, which are never matched and are excluded
        from the shares. A dash means there is nothing to divide by: no claim in that state and
        period could be placed in a county, or none of them was paid.
      </p>
    </div>
  );
}
