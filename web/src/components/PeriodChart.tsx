import * as Plot from "@observablehq/plot";
import { useEffect, useRef, useState } from "react";
import { formatPct, formatPctRange, formatPeriod } from "../lib/format";
import type { Measure, PeriodRange } from "../lib/headline";
import { stripPlotStyles, tidyPlotAria } from "../lib/plot";

/**
 * Lower–upper bound ranges per period: one row per period, claims above dollars. Hollow dot =
 * lower bound, filled dot = upper bound. One x axis (both measures are percentages).
 */

const OFFSET: Record<Measure, number> = { Claims: -7, Dollars: 7 };

function cssVar(el: Element, name: string, fallback: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function useColorScheme(): string {
  const q = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setDark(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return dark ? "dark" : "light";
}

export function PeriodChart({ data, periods, open }: { data: PeriodRange[]; periods: string[]; open?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const scheme = useColorScheme();

  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const color: Record<Measure, string> = {
      Claims: cssVar(host, "--series-1", "#257de0"),
      Dollars: cssVar(host, "--series-2", "#f47230"),
    };
    const surface = cssVar(host, "--surface-1", "#ffffff");
    const ink2 = cssVar(host, "--text-secondary", "#666666");
    const labels = periods.filter((p) => p !== "ALL").map((p) => formatPeriod(p, { open }));
    const rows = data
      .filter((d) => d.lower != null && d.upper != null)
      .map((d) => ({ ...d, label: formatPeriod(d.period, { open }) }));
    const max = Math.max(10, ...rows.map((d) => d.upper ?? 0));
    const top = labels[0];

    const perMeasure = (m: Measure) => {
      const sub = rows.filter((d) => d.measure === m);
      const dy = OFFSET[m];
      return [
        Plot.ruleY(sub, {
          y: "label", x1: "lower", x2: "upper", dy, stroke: color[m], strokeWidth: 2,
        }),
        Plot.dot(sub, {
          y: "label", x: "lower", dy, r: 4.5, fill: surface, stroke: color[m], strokeWidth: 2,
        }),
        Plot.dot(sub, {
          y: "label", x: "upper", dy, r: 4.5, fill: color[m], stroke: surface, strokeWidth: 2,
        }),
        // Direct label on the first period only (selective labelling; the legend names both).
        Plot.text(sub.filter((d) => d.label === top), {
          y: "label", x: "upper", dy, dx: 10, text: () => m, textAnchor: "start",
          fill: ink2, fontSize: 12,
        }),
      ];
    };

    const plot = Plot.plot({
      width,
      height: labels.length * 52 + 48,
      marginLeft: 72,
      marginRight: 64,
      marginBottom: 40,
      style: { fontSize: "12px", background: "transparent", color: ink2 },
      ariaLabel:
        "Range chart: share of claims and of dollars outside declared flood disasters, " +
        "lower to upper bound, by period of loss",
      x: {
        domain: [0, Math.ceil(max / 10) * 10],
        grid: true,
        label: "Outside declared flood disasters (lower to upper bound)",
        labelAnchor: "left",
        tickFormat: (d: number) => `${d}%`,
      },
      // "2020s (to date)" on two lines so it fits the left margin on narrow screens.
      y: {
        domain: labels,
        label: null,
        tickSize: 0,
        tickFormat: (l: string) => l.replace(" (", "\n("),
      },
      marks: [
        ...perMeasure("Claims"),
        ...perMeasure("Dollars"),
        Plot.tip(
          rows,
          Plot.pointer({
            y: "label",
            x: "upper",
            title: (d: (typeof rows)[number]) =>
              `${d.label}, ${d.measure.toLowerCase()}\n` +
              `Lower bound ${formatPct(d.lower)}\nUpper bound ${formatPct(d.upper)}\n` +
              `Range ${formatPctRange(d.lower, d.upper)}`,
          } as Plot.TipOptions),
        ),
      ],
    });
    stripPlotStyles(plot);
    tidyPlotAria(plot);
    plot.setAttribute("focusable", "false");
    host.replaceChildren(plot);
    return () => plot.remove();
  }, [data, periods, open, width, scheme]);

  return <div ref={ref} className="plot-chart" />;
}
