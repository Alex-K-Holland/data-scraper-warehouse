import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Counties } from "../data/types";
import type { EventRec } from "../lib/events";
import { EventCounty } from "./EventCounty";

const counties: Counties = { schema_version: 1, columns: ["county_name", "state_code"], counties: { "22071": ["Orleans (Parish)", "LA"], "66010": ["Guam (County-equivalent)", "GU"] } } as Counties;

const ev = (over: Partial<EventRec>): EventRec => ({
  fips5: "22071", loss_date: "1988-04-02", match_status: "outside_undeclared", is_reliable_period: true,
  in_designation_gap: true, claims: 964, paid: 3.7e6, avg_paid: 3864, state_disaster_number: null,
  state_disaster_title: null, nearest_disaster_number: 1246, nearest_title: "HURRICANE GEORGES", gap_days: 3812, ...over,
});
const html = (e: EventRec) => renderToStaticMarkup(<MemoryRouter><EventCounty e={e} counties={counties} /></MemoryRouter>);

describe("EventCounty: the county cell of the undeclared-floods table", () => {
  it.each(["1988-04-02", "1990-05-13", "1991-06-10"])("Orleans %s (in a designation gap) shows the badge next to the county", (d) => {
    const h = html(ev({ loss_date: d }));
    expect(h).toContain(">Orleans Parish, LA</a>");
    expect(h).toContain('<span class="tag">designation gap</span>');
    expect(h).toContain(`href="/map?view=year&amp;year=${d.slice(0, 4)}&amp;county=22071"`);
  });
  it("no badge outside a gap; before-1986 badge for early losses; no repeated name", () => {
    expect(html(ev({ in_designation_gap: false, loss_date: "2017-08-05" }))).not.toContain("tag");
    expect(html(ev({ in_designation_gap: false, is_reliable_period: false, loss_date: "1983-04-06" }))).toContain('<span class="tag">before 1986</span>');
    expect(html(ev({ fips5: "66010", in_designation_gap: false }))).toContain(">Guam</a>");
  });
});
