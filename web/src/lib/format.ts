// Number and date formatting for the site. All output is en-US; missing values render as an
// em dash. Dollars are nominal (no inflation adjustment), as exported.
const DASH = "—";

const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function formatCount(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? DASH : int.format(n);
}

/** Percent values as exported (already ×100). */
export function formatPct(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return `${v.toFixed(digits)}%`;
}

/**
 * A range "lo–hi", or one value when both ends format identically (so "$1.2 million–$1.2
 * million" and "100.0–100.0%" never appear). The site-wide rule for every range.
 */
export function formatRange<T>(lo: T, hi: T, fmt: (v: T) => string): string {
  const a = fmt(lo);
  const b = fmt(hi);
  return a === b ? a : `${a}–${b}`;
}

/** "20.7–23.9%": a lower–upper bound range with one % sign. */
export function formatPctRange(
  lower: number | null | undefined,
  upper: number | null | undefined,
  digits = 1,
): string {
  if (lower == null || upper == null || !Number.isFinite(lower) || !Number.isFinite(upper)) {
    return DASH;
  }
  const r = formatRange(lower, upper, (v) => v.toFixed(digits));
  return `${r}%`;
}

export function formatUSD(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? DASH : usd.format(v);
}

/** "$87.7 billion", "$950.0 million", "$12,345" (below one million: whole dollars). */
export function formatUSDCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const a = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(1)} billion`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)} million`;
  return usd.format(v);
}

/** "$1.2 million–$3.4 million", or one value when both ends format identically. */
export function formatUSDRange(lo: number, hi: number): string {
  return formatRange(lo, hi, formatUSDCompact);
}

/** "37–294", or one value when both ends format identically. */
export function formatCountRange(lo: number, hi: number): string {
  return formatRange(lo, hi, formatCount);
}

/** "1986–2026", or "2026" for a single year. */
export function formatYearRange(lo: number, hi: number): string {
  return formatRange(lo, hi, String);
}

const dateFmt = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

/** ISO date or timestamp -> "November 30, 2026" (UTC calendar date). */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00Z` : iso);
  return Number.isNaN(d.getTime()) ? DASH : dateFmt.format(d);
}

/** Periods still receiving claims (the export's open period; see export/tolerance.py). */
export const OPEN_PERIODS: ReadonlySet<string> = new Set(["2020-26"]);

/** "1986-89" -> "1986–89", "2020-26" -> "2020–26 (to date)", "ALL" -> allLabel. */
export function formatPeriod(p: string, allLabel = "All years"): string {
  if (p === "ALL") return allLabel;
  const label = p.replace("-", "–");
  return OPEN_PERIODS.has(p) ? `${label} (to date)` : label;
}
