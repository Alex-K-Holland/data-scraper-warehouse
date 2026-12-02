import { Link } from "react-router";
import type { Counties } from "../data/types";
import { countyLabel, placeNameShort } from "../lib/countyYear";
import { eventBadges, type EventRec } from "../lib/events";
import { Tags } from "./Tags";

/** An event's county: link to the map at that year and county, then its badges. */
export function EventCounty({ e, counties }: { e: EventRec; counties: Counties }) {
  const c = countyLabel(counties, e.fips5);
  const to = `/map?${new URLSearchParams({ view: "year", year: e.loss_date.slice(0, 4), county: e.fips5 })}`;
  return (
    <>
      <Link to={to}>{placeNameShort(c)}</Link>
      <Tags tags={eventBadges(e)} />
    </>
  );
}
