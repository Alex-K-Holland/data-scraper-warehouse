import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { data } from "../data/client";
import type { Manifest } from "../data/types";
import type { Loadable } from "../data/useData";
import { formatDate } from "../lib/format";
import { AUTHOR, GITHUB_URL, SHOW_M4_PAGES, SITE_NOTICE, SITE_TITLE } from "../lib/site";

// M4 pages keep their routes (main.tsx) but are linked only when SHOW_M4_PAGES is true.
const NAV = [
  { to: "/", label: "Home", end: true },
  { to: "/map", label: "Map", m4: true },
  { to: "/disasters", label: "Disasters", m4: true },
  { to: "/undeclared-floods", label: "Undeclared floods", m4: true },
  { to: "/methodology", label: "Methodology" },
].filter((n) => SHOW_M4_PAGES || !n.m4);

/** The manifest, re-checked on every navigation and whenever the tab becomes visible again (the
 * client re-reads it once it is older than MANIFEST_MAX_AGE_MS). A tab left open across a nightly
 * export therefore shows the new date instead of the one it loaded with. The last value stays on
 * screen while a re-check runs. */
function useLiveManifest(pathname: string): Loadable<Manifest> {
  const [m, setM] = useState<Loadable<Manifest>>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setTick((t) => t + 1);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  useEffect(() => {
    let live = true;
    data.manifest().then(
      (value) => live && setM({ state: "ready", value }),
      (error: unknown) =>
        live && setM((prev) => (prev.state === "ready" ? prev : { state: "error", error: error as Error })),
    );
    return () => {
      live = false;
    };
  }, [pathname, tick]);
  return m;
}

function DataAsOf({ pathname }: { pathname: string }) {
  const m = useLiveManifest(pathname);
  if (m.state === "loading") return <span>Data as of …</span>;
  if (m.state === "error") return <span>Data as of: unavailable</span>;
  const { data_as_of } = m.value;
  const ds = (name: string) => data_as_of.datasets.find((d) => d.dataset === name);
  const claims = ds("NfipClaims");
  const decl = ds("DisasterDeclarationsSummaries");
  return (
    <span>
      Data as of {formatDate(data_as_of.last_successful_transform)} (FEMA last updated NFIP claims{" "}
      {formatDate(claims?.fema_last_refresh)}, disaster declarations{" "}
      {formatDate(decl?.fema_last_refresh)}).
    </span>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    // After client-side navigation (not on first load), move focus to the main region so
    // keyboard and screen-reader users land on the new page's content.
    if (first.current) {
      first.current = false;
      return;
    }
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="wrap">
          <NavLink to="/" className="site-title" end>
            {SITE_TITLE}
          </NavLink>
          <nav aria-label="Main">
            <ul>
              {NAV.map((n) => (
                <li key={n.to}>
                  <NavLink to={n.to} end={n.end}>
                    {n.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>
      {SITE_NOTICE && (
        <aside className="site-notice" aria-label="Site status">
          <p className="wrap">{SITE_NOTICE}</p>
        </aside>
      )}
      <main id="main" tabIndex={-1} className="wrap">
        <Outlet />
      </main>
      <footer className="site-footer">
        <div className="wrap">
          <p>
            <DataAsOf pathname={pathname} />
          </p>
          <p>
            Source: FEMA OpenFEMA (NFIP Claims v3, Disaster Declarations Summaries v2). This
            product uses FEMA's OpenFEMA API but is not endorsed by FEMA.
          </p>
          <p>
            By {AUTHOR}
            {GITHUB_URL && (
              <>
                {" · "}
                <a href={GITHUB_URL}>Source code on GitHub</a>
              </>
            )}
          </p>
        </div>
      </footer>
      <ScrollRestoration />
    </>
  );
}
