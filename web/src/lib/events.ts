// Undeclared flood events (events.json): ≥ 10 outside claims in one county on one day.
import { records } from "../data/table";
import type { Events } from "../data/types";
import type { DisasterRec } from "./disasters";

export interface EventRec {
  fips5: string;
  loss_date: string;
  match_status: "outside_state_declared" | "outside_undeclared";
  is_reliable_period: boolean;
  in_designation_gap: boolean;
  claims: number;
  paid: number;
  avg_paid: number;
  state_disaster_number: number | null;
  state_disaster_title: string | null;
  nearest_disaster_number: number | null;
  nearest_title: string | null;
  gap_days: number | null;
}

/** Badges shown next to an event's county: designation gap, and before 1986 (less reliable). */
export function eventBadges(e: Pick<EventRec, "in_designation_gap" | "is_reliable_period">): string[] {
  const b: string[] = [];
  if (e.in_designation_gap) b.push("designation gap");
  if (!e.is_reliable_period) b.push("before 1986");
  return b;
}

export function eventRecords(e: Events): EventRec[] {
  return records(e) as EventRec[];
}

export interface EventFilter {
  /** Also show events in a county not designated while a flood declaration was active elsewhere in the state. */
  includeStateDeclared: boolean;
  /** Also show loss years before 1986. */
  includeEarly: boolean;
  state?: string;
}

/** The website default (events.json default_filter): outside_undeclared, loss year ≥ 1986. */
export const DEFAULT_EVENT_FILTER: EventFilter = { includeStateDeclared: false, includeEarly: false };

export function filterEvents(rows: EventRec[], f: EventFilter, stateOf: (fips: string) => string): EventRec[] {
  return rows.filter(
    (e) =>
      (f.includeStateDeclared || e.match_status === "outside_undeclared") &&
      (f.includeEarly || e.is_reliable_period) &&
      (!f.state || stateOf(e.fips5) === f.state),
  );
}

export type EventSort = "claims" | "paid" | "avg_paid" | "loss_date" | "gap_days";

export function sortEvents(rows: EventRec[], key: EventSort, dir: "asc" | "desc"): EventRec[] {
  const s = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    let c: number;
    if (av == null || bv == null) return av == null && bv == null ? 0 : av == null ? 1 : -1; // nulls last
    else if (typeof av === "string") c = av.localeCompare(bv as string);
    else c = av - (bv as number);
    return s * c || b.claims - a.claims || a.loss_date.localeCompare(b.loss_date) || a.fips5.localeCompare(b.fips5);
  });
}

/**
 * Whether the loss date falls before or after the nearest declaration's incident period
 * (begin .. end, or begin + 30 days when FEMA gives no end, as in the matching rule).
 */
export function gapSide(e: Pick<EventRec, "loss_date">, d: Pick<DisasterRec, "incident_begin_date"> | undefined): "before" | "after" | null {
  if (!d?.incident_begin_date) return null;
  return e.loss_date < d.incident_begin_date ? "before" : "after";
}

export function formatGap(days: number | null, side: "before" | "after" | null): string {
  if (days == null) return "—";
  const n = `${days.toLocaleString("en-US")} ${days === 1 ? "day" : "days"}`;
  return side ? `${n} ${side}` : n;
}
