import { data } from "../data/client";
import { useData } from "../data/useData";
import { lagMonths } from "../lib/lag";
import { formatCount, formatYearRange } from "../lib/format";

const WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

/** The lag figures, computed in the export from the declarations (declaration_lag.json). */
function useLag() {
  const l = useData("declaration-lag", () => data.declarationLag());
  return l.state === "ready" && l.value.median_days != null && l.value.p90_days != null ? l.value : null;
}

/**
 * "a median of 62 days after the flood begins (90% within 115 days), so claims from roughly the
 * last four months". Falls back to words without figures if the file is missing (older export).
 */
export function LagSentence({ subject }: { subject: string }) {
  const l = useLag();
  if (!l) {
    return (
      <>
        FEMA declares a major flood disaster typically about two months after the flood begins, so{" "}
        {subject} from the last few months may still become matched.
      </>
    );
  }
  const months = lagMonths(l.p90_days!);
  return (
    <>
      FEMA declares a major flood disaster a median of {l.median_days} days after the flood begins
      (90% within {l.p90_days} days), so {subject} from roughly the last {WORDS[months] ?? months}{" "}
      months may still become matched.
    </>
  );
}

/** The basis of the figures, for Methodology. */
export function LagBasis() {
  const l = useLag();
  if (!l) return <>the declarations in the data</>;
  return (
    <>
      the {formatCount(l.declarations)} flood-related major-disaster (DR) declarations with incidents
      in {formatYearRange(l.first_incident_year, l.last_incident_year)}: days from the incident's begin date to the
      declaration date, median {l.median_days} and 90th percentile {l.p90_days} (computed by every
      export, file <code>declaration_lag.json</code>)
    </>
  );
}
