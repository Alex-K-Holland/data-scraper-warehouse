# web/ — public website (React SPA)

**Status: M3 skeleton (2026-12-01).** Vite + React + TypeScript + React Router; home page with
the headline, methodology page, placeholders for Map, Disasters and Undeclared floods (routes
only; linked from the nav when `SHOW_M4_PAGES` in `src/lib/site.ts` is true, for M4).
Not deployed yet. Design: [`docs/website.md`](../docs/website.md).

A static single-page app that reads the published export of the warehouse's `mart` views
(`/data/manifest.json`, then `/data/<run_id>/…`); the browser never talks to the database.

## Develop
```bash
npm install
# a local export, served by Vite at /data (dev and preview):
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
| `npm run csp-check -- http://localhost:4173 / /methodology` | headless Chrome against `preview`: fails on console errors, CSP violations or failed requests (also hovers the chart) |

## Layout
- `src/data/client.ts`: manifest → run files, cached per run; a 404 (run pruned while the tab was
  open) re-reads the manifest once. The public manifest is slim (run_id, data_as_of); the file
  list with checksums is `runManifest()` (`/data/<run_id>/manifest.json`). `src/data/types.ts` is **generated** from the export's JSON
  Schemas (`python -m dw_etl.export.gen_ts > web/src/data/types.ts`); don't edit it.
- `src/lib/`: formatting, headline derivations, state names, site constants, the Plot CSP helper.
- `src/components/`: layout (header, footer with data date and FEMA attribution), period chart
  (Observable Plot, lazy-loaded), state table.
- `src/pages/`: Home, Methodology, placeholders.

## Rules
- **CSP is `'self'` only** (no inline scripts or `<style>`, no external fonts, CDNs or APIs). Plot
  appends a `<style>` element to each chart; `stripPlotStyles` removes it before the SVG is
  attached and `styles.css` carries the same rules. Inline styles set through the DOM
  (`element.style`, React `style={}`) are allowed; `style="…"` attributes in HTML are not.
- Numbers come from the export as published (shares 1 dp, whole dollars); the UI formats, never
  recomputes headline figures.
- Accessibility: semantic landmarks, skip link, focus moved to `<main>` on navigation, sortable
  table headers are buttons with `aria-sort`, every chart has a visible data table.

## Deploy (manual; not run yet)
`scripts/deploy.sh [--dry-run] [--profile alex] [--bucket NAME] [--skip-build]`: lint, test,
build, then upload to `s3://floods-site-<account_id>/site/`: hashed `assets/` immutable
(1 year), other files 1 hour, `index.html` last with `max-age=60`. Old assets are kept, so open
pages keep working. It never touches `data/`.

**Rollback:** each deploy saves the live `index.html` to `web/.deploy-history/<UTC>-<sha>/`
(git-ignored); re-upload it with `--content-type "text/html; charset=utf-8" --cache-control
"public, max-age=60"` (see the script header). Live within 60 s. Build output (`dist/`) and
`node_modules/` are git-ignored.
