# web/ — public website (React SPA)

**Status: live at https://floods.alexkholland.dev (M4 deployed 2026-12-02; M5 polish in review).**
Vite + React + TypeScript + React Router; home page with the headline, county map (`/map`),
flood declarations (`/disasters`, `/disasters/:number`), undeclared flood events
(`/undeclared-floods`), methodology, and a not-found page. `SHOW_M4_PAGES` in `src/lib/site.ts`
hides the three M4 nav links if set to false (routes stay); `REPO_PUBLIC` shows the footer's
GitHub link and the Methodology "About" section once the repository is public. Design:
[`docs/website.md`](../docs/website.md).

A static single-page app that reads the published export of the warehouse's `mart` views
(`/data/manifest.json`, then `/data/<run_id>/…`); the browser never talks to the database.

## Develop
```bash
npm install
# data served by Vite at /data (dev and preview), either the live site's published export:
npm run data:live                     # -> ../.data-export, every file sha256-checked
# or a local export from a warehouse:
(cd .. && PGUSER=analyst_ro dw-etl export --dest "file://$PWD/.data-export")   # or DATA_DIR=/path
npm run dev
```

| script | |
|---|---|
| `npm run dev` | dev server, `/data` from `../.data-export` (or `$DATA_DIR`) |
| `npm run build` | `tsc -b` + production build into `dist/` |
| `npm run preview` | serves `dist/` **with the production CSP and security headers** |
| `npm test` | Vitest (data client, formatting, headline derivations) |
| `npm run lint` / `typecheck` | ESLint / TypeScript |
| `npm run csp-check -- http://localhost:4173 / /methodology /map …` | headless Chrome against `preview`: fails on console errors, CSP violations or failed requests (also hovers the chart or map) |
| `npm run data:live [-- --dest DIR --base URL]` | downloads the current published run (manifest, then every file listed in the run manifest, sha256-checked) into `../.data-export` |
| `npm run a11y -- http://localhost:4173 [--shots .review]` | axe-core (WCAG 2.2 A/AA + best practice) on every route, light and dark, 375 px and 1280 px, plus page overflow and a keyboard drive of the map and slider (playwright-core with the system Chrome; `CHROME=` overrides). `--shots` saves full-page screenshots to the git-ignored `web/.review/` |

## Layout
- `src/data/client.ts`: manifest → run files, cached per run; a 404 (run pruned while the tab was
  open) re-reads the manifest once. The public manifest is slim (run_id, data_as_of); the file
  list with checksums is `runManifest()` (`/data/<run_id>/manifest.json`). `src/data/types.ts` is **generated** from the export's JSON
  Schemas (`python -m dw_etl.export.gen_ts > web/src/data/types.ts`); don't edit it.
- `src/lib/`: formatting, headline derivations, state names, site constants, the Plot CSP helper.
- `src/components/`: layout (header, footer with data date and FEMA attribution), period chart
  (Observable Plot, lazy-loaded), state table, `CountyMap` (canvas choropleth), legend, sortable
  headers.
- `src/pages/`: Home, Methodology (main bundle); MapPage, DisastersPage, DisasterDetail,
  UndeclaredPage (one lazy chunk each, `React.lazy` so the header and footer stay up while one
  loads); 404.
- `src/lib/countyYear.ts`, `disasters.ts`, `events.ts`: the M4 data logic (metrics, color bins,
  filters, sorting; tested in `m4.test.ts`). `src/lib/geo.ts`: county geometry.

## Maps
- **Geometry:** `us-atlas` `counties-10m.json` (Census 2017 boundaries), imported with `?url`,
  so it ships as a hashed, immutable asset from `site/assets/` (842 KB, 260 KB gzipped, loaded
  only by the map pages). No CDN. Projected with d3-geo `geoAlbersUsa` (AK and HI as insets).
  PR, VI, GU, AS and MP are not in that projection: the map page lists them in a table, as it
  does any county code without a 2017 boundary.
- **Canvas** (not SVG) for ~3,200 counties: paths are projected once per width into `Path2D`s;
  redraws only refill. Hit testing: bounding box, then `isPointInPath`.
- **Colors:** CSS custom properties `--map-*` in `styles.css` (the canvas reads them, so light
  and dark mode match the legend). One-hue sequential blue (the site's series-1 ramp, light →
  dark; the anchor flips in dark mode), neutral greys for "fewer than 10 claims" and "no
  claims", two-tone 45° hatching for designation gaps (visible on every fill).
- **Views:** `view=period` (default) reads `county_period/<period>.json` (default
  `all_1986_plus`), `view=year` reads `county_year/<year>.json`. `?year=` without `view=` opens
  the year view; if `county_period/index.json` is missing (older export) only the year view is
  offered.
- **Scale:** fixed: 0–100% for shares; log-decade bins for counts and dollars from
  `county_year/index.json` (year view, max over all years) or `county_period/index.json`
  (period view, max over all periods).
- **Keyboard:** the canvas is focusable; arrow keys move to the nearest county in that direction,
  Enter selects (outline + details panel + `?county=`), Escape closes the tooltip. A polite live
  region reads the focused county. Every map has a table with the same data.
- **Metrics:** `lower` / `upper` = share of the county-year's claims outside (lower / upper bound),
  fixed 0–100% bins (0, <10, 10–25, 25–50, 50–75, 75–100%); county-years with < 10 claims are
  grey and get no share; the Top-20 table for a share only ranks counties with ≥ 25 claims (single year) or
  ≥ 100 claims (period view), stated on the page.
  `claims` (total) and `dollars` (outside, lower bound) keep log-decade bins from the index.
  The latest year and the open period (the decade of the latest loss year, e.g. the 2020s; all years in one line) carry notes on why they
  read high; the lag figures come from `declaration_lag.json` (`components/DeclarationLag.tsx`,
  also used on the home page and in Methodology §10).
- **Ranges:** every lower–upper range goes through `formatRange` (`lib/format.ts`): one value
  when both ends format identically ("$11.7 million", not "$11.7 million–$11.7 million").
- **Deep links:** `/map?view=period&period=all_1986_plus|1986-89|1990s|2000s|2010s|2020s` (one key per decade with data; the pre-2026-12-06 `2020-26` still works),
  `/map?view=year&year=2017`, plus `&metric=lower|upper|claims|dollars&county=48201`; the disasters
  and events filters and sorts are in the query string too.

## Meta and discoverability
- `index.html` has the static defaults that crawlers and link previews read: title, description,
  canonical link, Open Graph and Twitter card tags with `public/og-image.png` (1200×630, the
  multi-year map with the headline range; regenerate it when the headline moves).
- `usePageMeta()` (`src/lib/site.ts`) updates the title, description, canonical URL (path only,
  no query), `og:*`/`twitter:*` and a `robots: noindex` for unknown routes and declaration
  numbers on every navigation. `site.test.ts` checks that `index.html` matches the defaults.
- `public/robots.txt` (allow all, sitemap) and `public/sitemap.xml` (the five pages; declaration
  pages are reached from `/disasters`).
- **Layout stability:** `<main>` has `min-height: 100vh`, so the footer starts below the first
  screen and is not pushed down when a page's data arrives; the declaration page reserves the
  map's space (`.map-pending`) while it loads.

## Rules
- **CSP is `'self'` only** (no inline scripts or `<style>`, no external fonts, CDNs or APIs). Plot
  appends a `<style>` element to each chart; `stripPlotStyles` removes it before the SVG is
  attached and `styles.css` carries the same rules. Inline styles set through the DOM
  (`element.style`, React `style={}`) are allowed; `style="…"` attributes in HTML are not.
- Numbers come from the export as published (shares 1 dp, whole dollars); the UI formats, never
  recomputes headline figures.
- Accessibility: semantic landmarks, skip link, focus moved to `<main>` on navigation, sortable
  table headers are buttons with `aria-sort`, every chart and map has a visible data table,
  `npm run a11y` passes with 0 axe violations. Plot's per-mark `<g aria-label>` is removed
  (`tidyPlotAria`), the chart svg is `role="img"` with its own label.

## Deploy (manual, from the workstation)
`scripts/deploy.sh [--dry-run] [--profile alex] [--bucket NAME] [--skip-build]`: lint, test,
build, then upload to `s3://floods-site-<account_id>/site/`: hashed `assets/` immutable
(1 year), other files 1 hour, `index.html` last with `max-age=60`. Old assets are kept, so open
pages keep working. It never touches `data/`.

**Rollback:** each deploy saves the live `index.html` to `web/.deploy-history/<UTC>-<sha>/`
(git-ignored); re-upload it with `--content-type "text/html; charset=utf-8" --cache-control
"public, max-age=60"` (see the script header). Live within 60 s. Build output (`dist/`) and
`node_modules/` are git-ignored.
