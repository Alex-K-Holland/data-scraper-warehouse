import { useEffect } from "react";

export const SITE_TITLE = "Flood claims outside declared disasters";
/** Canonical origin (canonical links, Open Graph URLs, sitemap). */
export const SITE_URL = "https://floods.alexkholland.dev";
export const AUTHOR = "Alex K. Holland";
/** M4 pages (Map, Disasters, Undeclared floods) in the nav; false hides the links (routes stay). */
export const SHOW_M4_PAGES = true;

/** Flip to true once the GitHub repository is public (then deploy): shows the footer's source
 * link and the Methodology page's "About" section. Nothing points at the repo while false. */
export const REPO_PUBLIC = true;
export const REPO_URL = "https://github.com/Alex-K-Holland/data-scraper-warehouse";
/** Public repository link; empty while the repo is private. Nothing is shown while empty. */
export const GITHUB_URL = REPO_PUBLIC ? REPO_URL : "";

/** One-line notice under the header on every page; null shows nothing. Set while the homelab
 * pipeline is paused (2026-12-06, until spring 2027); set back to null when it runs again. */
export const SITE_NOTICE: string | null =
  "Data as of Dec 6, 2026 (FEMA claims through mid-Nov 2026). Pipeline paused until spring 2027.";

/** The home page's description; also the static one in index.html (keep them in sync). */
export const DEFAULT_DESCRIPTION =
  "How many NFIP flood-insurance claims fall outside federally declared flood disasters: lower and upper bound by period, state and county, from FEMA OpenFEMA data.";

export interface PageMeta {
  /** Page title without the site name; "" for the home page. */
  title: string;
  description?: string;
  /** Unknown routes and missing records: keep them out of search indexes. */
  noindex?: boolean;
}

export function documentTitle(title: string): string {
  return title ? `${title} · ${SITE_TITLE}` : SITE_TITLE;
}

/** Canonical URL of a path: the origin plus the path, no query string or hash (the map's view
 * parameters are states of one page), no trailing slash except for the home page. */
export function canonicalUrl(pathname: string): string {
  const p = pathname.replace(/\/+$/, "");
  return SITE_URL + (p || "/");
}

function setMeta(selector: string, attr: "content" | "href", value: string) {
  document.head.querySelector(selector)?.setAttribute(attr, value);
}

/** Updates the head for client-side navigation: title, description, canonical link, Open Graph
 * and Twitter tags (index.html carries the static defaults that link previews read), robots. */
export function applyPageMeta({ title, description = DEFAULT_DESCRIPTION, noindex = false }: PageMeta,
  pathname: string = window.location.pathname) {
  const full = documentTitle(title);
  const url = canonicalUrl(pathname);
  document.title = full;
  setMeta('meta[name="description"]', "content", description);
  setMeta('link[rel="canonical"]', "href", url);
  setMeta('meta[property="og:title"]', "content", title || SITE_TITLE);
  setMeta('meta[property="og:description"]', "content", description);
  setMeta('meta[property="og:url"]', "content", url);
  setMeta('meta[name="twitter:title"]', "content", title || SITE_TITLE);
  setMeta('meta[name="twitter:description"]', "content", description);
  let robots = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]');
  if (noindex) {
    if (!robots) {
      robots = document.createElement("meta");
      robots.name = "robots";
      document.head.appendChild(robots);
    }
    robots.content = "noindex";
  } else {
    robots?.remove();
  }
}

export function usePageMeta(meta: PageMeta) {
  const { title, description, noindex } = meta;
  useEffect(() => {
    applyPageMeta({ title, description, noindex });
  }, [title, description, noindex]);
}

/** Title only (default description). */
export function useTitle(title: string) {
  usePageMeta({ title });
}
