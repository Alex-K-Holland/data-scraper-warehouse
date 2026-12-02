import type { Dir } from "../lib/sort";



/** A sortable column header: a button inside the th, with aria-sort. */
export function SortTh<K extends string>({
  k,
  label,
  sort,
  onSort,
  numeric = false,
}: {
  k: K;
  label: string;
  sort: { key: K; dir: Dir };
  onSort: (k: K) => void;
  numeric?: boolean;
}) {
  const on = sort.key === k;
  return (
    <th
      scope="col"
      className={numeric ? "num" : undefined}
      aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button type="button" onClick={() => onSort(k)}>
        {label}
        <span aria-hidden="true" className="sort-mark">
          {on ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
        </span>
      </button>
    </th>
  );
}

/** "Show more" for long tables. */
export function ShowMore({ shown, total, onMore, step }: { shown: number; total: number; onMore: () => void; step: number }) {
  if (shown >= total) return null;
  return (
    <p>
      <button type="button" className="more" onClick={onMore}>
        Show {Math.min(step, total - shown).toLocaleString("en-US")} more
      </button>{" "}
      <span className="note">
        ({shown.toLocaleString("en-US")} of {total.toLocaleString("en-US")} shown)
      </span>
    </p>
  );
}
