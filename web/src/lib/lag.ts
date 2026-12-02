// Declaration lag helpers (kept out of countyYear.ts: the home page uses them).

/** "roughly the last four months": the 90th-percentile lag in whole months (at least 1). */
export function lagMonths(p90Days: number): number {
  return Math.max(1, Math.round(p90Days / 30.44));
}
