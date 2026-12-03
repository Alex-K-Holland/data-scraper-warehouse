import { describe, expect, it } from "vitest";
import { DEFAULT_DESCRIPTION, GITHUB_URL, REPO_PUBLIC, SITE_TITLE, SITE_URL, canonicalUrl, documentTitle } from "./site";
import html from "../../index.html?raw";
import ogImage from "../../public/og-image.png?inline";
import robots from "../../public/robots.txt?raw";
import sitemap from "../../public/sitemap.xml?raw";

const meta = (attr: string, key: string) =>
  html.match(new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`))?.[1];

describe("site meta", () => {
  it("canonical URLs drop the query, hash and trailing slash", () => {
    expect(canonicalUrl("/")).toBe(`${SITE_URL}/`);
    expect(canonicalUrl("")).toBe(`${SITE_URL}/`);
    expect(canonicalUrl("/map")).toBe(`${SITE_URL}/map`);
    expect(canonicalUrl("/disasters/4332/")).toBe(`${SITE_URL}/disasters/4332`);
  });

  it("titles carry the site name, the home page only the site name", () => {
    expect(documentTitle("")).toBe(SITE_TITLE);
    expect(documentTitle("Map")).toBe(`Map · ${SITE_TITLE}`);
  });

  it("index.html's static tags match the app's defaults", () => {
    expect(meta("name", "description")).toBe(DEFAULT_DESCRIPTION);
    expect(meta("property", "og:description")).toBe(DEFAULT_DESCRIPTION);
    expect(meta("name", "twitter:description")).toBe(DEFAULT_DESCRIPTION);
    expect(meta("property", "og:title")).toBe(SITE_TITLE);
    expect(html).toContain(`<title>${SITE_TITLE}</title>`);
    expect(html).toContain(`<link rel="canonical" href="${SITE_URL}/" />`);
    expect(meta("property", "og:image")).toBe(`${SITE_URL}/og-image.png`);
    expect(meta("name", "twitter:card")).toBe("summary_large_image");
  });

  it("the OG image is a 1200×630 PNG", () => {
    expect(ogImage.startsWith("data:image/png;base64,")).toBe(true);
    const bytes = Uint8Array.from(atob(ogImage.split(",")[1] ?? ""), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(1, 4))).toBe("PNG");
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([1200, 630]);
  });

  it("robots.txt and sitemap.xml point at the canonical origin", () => {
    expect(robots).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? "");
    expect(locs).toContain(`${SITE_URL}/`);
    expect(locs.every((l) => l === canonicalUrl(l.slice(SITE_URL.length)))).toBe(true);
  });

  it("the GitHub link stays hidden until the repo is public", () => {
    expect(GITHUB_URL).toBe(REPO_PUBLIC ? "https://github.com/Alex-K-Holland/data-scraper-warehouse" : "");
  });
});
