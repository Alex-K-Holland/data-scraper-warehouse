import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { hitTest, neighbor, project, type Dir, type Geo } from "../lib/geo";

/** Fill token per county: CSS custom properties --map-none, --map-few, --seq-0 … --seq-5. */
export type FillToken = "none" | "few" | `seq-${number}`;

export interface CountyMapProps {
  geo: Geo;
  /** Restrict to these state FIPS prefixes (zoomed map); default: the whole projection. */
  only?: Set<string>;
  fill: (fips: string) => FillToken;
  hatch?: (fips: string) => boolean;
  /** Accessible name of the map; the table next to it carries the same data. */
  label: string;
  /** One-line text for the live region when the focused county changes. */
  describe: (fips: string) => string;
  tooltip: (fips: string) => ReactNode;
  selected?: string | null;
  onSelect?: (fips: string | null) => void;
  /** Change to force a redraw (data or metric changed). */
  version: string;
}

const TOKENS = ["none", "few", "seq-0", "seq-1", "seq-2", "seq-3", "seq-4", "seq-5", "border", "state", "hatch", "focus", "text"];

function readColors(el: Element): Record<string, string> {
  const cs = getComputedStyle(el);
  return Object.fromEntries(TOKENS.map((t) => [t, cs.getPropertyValue(`--map-${t}`).trim() || cs.getPropertyValue(`--${t}`).trim() || "#888"]));
}

function useDarkScheme(): boolean {
  const q = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setDark(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return dark;
}

/**
 * 45° hatching, 6 CSS px apart: a hatch-colored line with a halo line beside it, so it stays
 * visible on both the lightest and the darkest fill. Drawn at device resolution.
 */
function hatchPattern(ctx: CanvasRenderingContext2D, color: string, halo: string, dpr: number): CanvasPattern | null {
  const s = Math.round(6 * dpr);
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d");
  if (!g) return null;
  const diag = (off: number, col: string) => {
    g.strokeStyle = col;
    g.lineWidth = Math.max(1, dpr);
    g.beginPath();
    for (const k of [-s, 0, s]) {
      g.moveTo(k + off, s);
      g.lineTo(k + s + off, 0);
    }
    g.stroke();
  };
  diag(Math.max(1, dpr), halo);
  diag(0, color);
  const p = ctx.createPattern(c, "repeat");
  p?.setTransform(new DOMMatrix().scale(1 / dpr));
  return p;
}

export function CountyMap(props: CountyMapProps) {
  const { geo, only, fill, hatch, label, describe, tooltip, selected = null, onSelect, version } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<{ fips: string; x: number; y: number; via: "pointer" | "key" } | null>(null);
  const [announce, setAnnounce] = useState("");
  const dark = useDarkScheme();

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onlyKey = only ? [...only].sort().join(",") : "";
  const proj = useMemo(
    () => (width ? project(geo, width, only) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onlyKey identifies `only`
    [geo, width, onlyKey],
  );

  // Draw.
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !proj) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(proj.width * dpr);
    cv.height = Math.round(proj.height * dpr);
    cv.style.height = `${proj.height}px`;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const col = readColors(cv);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, proj.width, proj.height);
    const pat = hatch ? hatchPattern(ctx, col.hatch!, col.none!, dpr) : null;
    ctx.lineJoin = "round";
    ctx.lineWidth = only ? 0.6 : 0.25;
    ctx.strokeStyle = col.border!;
    for (const it of proj.items) {
      ctx.fillStyle = col[fill(it.fips)] ?? col.none!;
      ctx.fill(it.path);
      if (pat && hatch?.(it.fips)) {
        ctx.fillStyle = pat;
        ctx.fill(it.path);
      }
      ctx.stroke(it.path);
    }
    if (proj.states) {
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = col.state!;
      ctx.stroke(proj.states);
    }
    if (proj.outline) {
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = col.state!;
      ctx.stroke(proj.outline);
    }
    const ring = (fips: string | null, color: string, w: number) => {
      const it = fips ? proj.items.find((i) => i.fips === fips) : undefined;
      if (!it) return;
      ctx.lineWidth = w + 2;
      ctx.strokeStyle = col.none!;
      ctx.stroke(it.path);
      ctx.lineWidth = w;
      ctx.strokeStyle = color;
      ctx.stroke(it.path);
    };
    ring(selected, col.text!, 2);
    if (active && active.fips !== selected) ring(active.fips, col.focus!, 2);
    // fill/hatch identity changes with `version`; colors with `dark`.
  }, [proj, version, dark, selected, active, fill, hatch, only]);

  const centroids = useMemo(() => proj?.items ?? [], [proj]);

  const show = useCallback(
    (fips: string, via: "pointer" | "key", x?: number, y?: number) => {
      const it = proj?.items.find((i) => i.fips === fips);
      if (!it) return;
      setActive({ fips, via, x: x ?? it.c[0], y: y ?? it.c[1] });
      if (via === "key") setAnnounce(describe(fips));
    },
    [proj, describe],
  );

  const pick = (e: React.PointerEvent<HTMLCanvasElement>): string | null => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx || !proj) return null;
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return hitTest(proj, ctx, x, y);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const f = pick(e);
    const r = e.currentTarget.getBoundingClientRect();
    if (f) show(f, "pointer", e.clientX - r.left, e.clientY - r.top);
    else if (active?.via === "pointer") setActive(null);
  };

  const onClick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const f = pick(e);
    const r = e.currentTarget.getBoundingClientRect();
    if (f) show(f, "pointer", e.clientX - r.left, e.clientY - r.top);
    onSelect?.(f && f !== selected ? f : null);
  };

  const start = () => {
    if (!proj || proj.items.length === 0) return null;
    if (selected && proj.items.some((i) => i.fips === selected)) return selected;
    // the county nearest the middle of the map
    const mx = proj.width / 2;
    const my = proj.height / 2;
    return proj.items.reduce((a, b) => (Math.hypot(b.c[0] - mx, b.c[1] - my) < Math.hypot(a.c[0] - mx, a.c[1] - my) ? b : a)).fips;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const dirs: Record<string, Dir> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    const d = dirs[e.key];
    if (d) {
      e.preventDefault();
      const from = active?.fips ?? start();
      if (!from) return;
      const next = active ? neighbor(centroids, from, d) : from;
      if (next) show(next, "key");
    } else if ((e.key === "Enter" || e.key === " ") && active) {
      e.preventDefault();
      onSelect?.(active.fips === selected ? null : active.fips);
    } else if (e.key === "Escape") {
      setActive(null);
      setAnnounce("");
    }
  };

  const onFocus = () => {
    const f = start();
    if (f && !active) show(f, "key");
  };

  const tipW = 260;
  const tipLeft = active && proj ? Math.min(Math.max(0, active.x + 14), Math.max(0, proj.width - tipW)) : 0;
  const tipTop = active && proj ? (active.y > proj.height * 0.55 ? active.y - 14 : active.y + 18) : 0;
  const tipAbove = !!(active && proj && active.y > proj.height * 0.55);

  return (
    <div className="county-map" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="application"
        aria-roledescription="map"
        aria-label={`${label}. Arrow keys move between counties, Enter selects, Escape closes the details. The table below has the same data.`}
        onPointerMove={onPointerMove}
        onPointerLeave={() => active?.via === "pointer" && setActive(null)}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={() => active?.via === "key" && setActive(null)}
      />
      {active && (
        <div
          className={`map-tip${tipAbove ? " above" : ""}`}
          style={{ left: tipLeft, top: tipTop, maxWidth: tipW }}
          aria-hidden="true"
        >
          {tooltip(active.fips)}
        </div>
      )}
      <p className="visually-hidden" aria-live="polite">
        {announce}
      </p>
    </div>
  );
}
