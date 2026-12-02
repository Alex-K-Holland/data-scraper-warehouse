// Disaster declarations (disasters/index.json) and per-declaration county claims.
import { records } from "../data/table";
import type { Disaster, DisastersIndex } from "../data/types";
import { formatDate } from "./format";
import { stateName } from "./states";

export interface DisasterRec {
  disaster_number: number;
  declaration_string: string;
  declaration_type: "DR" | "EM";
  incident_type: string;
  title: string;
  state_code: string;
  declaration_date: string;
  incident_begin_date: string | null;
  incident_end_date: string | null;
  claims: number;
  total_paid: number;
  flood_relevance_reason: "incident_type" | "title";
}

export function disasterRecords(idx: DisastersIndex): DisasterRec[] {
  return records(idx) as DisasterRec[];
}

export const TYPE_LABEL: Record<string, string> = { DR: "Major disaster", EM: "Emergency" };

/** Why the declaration counts as a flood disaster (Methodology §2). */
export function relevanceLabel(d: Pick<DisasterRec, "flood_relevance_reason" | "incident_type">): string {
  return d.flood_relevance_reason === "incident_type"
    ? `Incident type: ${d.incident_type}`
    : `Title names a flood hazard (incident type: ${d.incident_type})`;
}

/** FEMA's public page for a declaration. */
export const femaUrl = (n: number) => `https://www.fema.gov/disaster/${n}`;

export type DisasterSort = "claims" | "total_paid" | "declaration_date" | "disaster_number";

export interface DisasterFilter {
  q?: string;
  state?: string;
  type?: "" | "DR" | "EM";
  year?: number | null;
}

export function filterDisasters(rows: DisasterRec[], f: DisasterFilter): DisasterRec[] {
  const q = (f.q ?? "").trim().toLowerCase();
  const num = q.replace(/^(dr|em)[-\s]?/, "").replace(/-[a-z]{2}$/, "");
  return rows.filter((d) => {
    if (d.claims <= 0) return false;
    if (f.state && d.state_code !== f.state) return false;
    if (f.type && d.declaration_type !== f.type) return false;
    if (f.year && Number(d.declaration_date.slice(0, 4)) !== f.year) return false;
    if (!q) return true;
    return (
      (/^\d+$/.test(num) && String(d.disaster_number) === num) ||
      d.declaration_string.toLowerCase().includes(q) ||
      d.title.toLowerCase().includes(q) ||
      d.state_code.toLowerCase() === q ||
      stateName(d.state_code).toLowerCase().includes(q)
    );
  });
}

export function sortDisasters(rows: DisasterRec[], key: DisasterSort, dir: "asc" | "desc"): DisasterRec[] {
  const s = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    const c = typeof av === "string" ? av.localeCompare(bv as string) : (av as number) - (bv as number);
    return s * c || b.claims - a.claims || a.disaster_number - b.disaster_number;
  });
}

export interface DisasterCountyRec {
  fips5: string;
  claims: number;
  paid: number;
}

export function disasterCounties(d: Disaster): DisasterCountyRec[] {
  return (records(d) as DisasterCountyRec[]).sort((a, b) => b.claims - a.claims || a.fips5.localeCompare(b.fips5));
}

export function incidentPeriod(d: Pick<DisasterRec, "incident_begin_date" | "incident_end_date">): string {
  if (!d.incident_begin_date) return "—";
  if (!d.incident_end_date) return `${formatDate(d.incident_begin_date)} (no end date)`;
  if (d.incident_end_date === d.incident_begin_date) return formatDate(d.incident_begin_date);
  return `${formatDate(d.incident_begin_date)} – ${formatDate(d.incident_end_date)}`;
}
