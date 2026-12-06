# Website (Phase 3)

**Status (2026-12-06): paused.** Live at `https://floods.alexkholland.dev` (site deployed from `4cd211c`, then the paused-notice PR), serving the final export `20261206T202107Z-e73` (FEMA declarations 2026-12-05, claims 2026-11-16). The homelab pipeline is paused until spring 2027: the CT 220 timer is disabled, and the exporter key is deactivated (not deleted) for the pause. `SITE_NOTICE` in `web/src/lib/site.ts` shows the pause on every page; set it to `null` and redeploy when the pipeline runs again. M0–M5 done; the repository is public.

## Architecture (planned)
```
warehouse mart.* ──export step (M2)──▶ static JSON/CSV ──▶ private S3 bucket
                                                            │ (origin access control)
                         browser ◀── CloudFront (HTTPS, ACM cert in us-east-1) ◀┘
                         React SPA (web/, M3–M4)
```
- **Data:** a periodic export of the `mart` views (see `docs/architecture.md` → Database → `mart`)
  to static files; the browser never talks to Postgres.
- **Hosting:** private S3 + CloudFront; infrastructure as code in `infra/aws/` (Terraform).
- **Rules shown on the site:** headline definitions, 1986 cutoff, upper/lower bound,
  designation gaps, small-cell greying; the methodology page is drafted from the project notes.

## M1: AWS infrastructure (Terraform, `infra/aws/`)
- **State:** `bootstrap/` creates the state bucket `floods-tfstate-<account_id>` (us-east-2, versioned,
  SSE-S3, TLS-only, `prevent_destroy`); both configurations keep their state there with S3 lockfiles.
- **Hosting:** private bucket `floods-site-<account_id>` with prefixes `site/` and `data/`, read only by
  CloudFront through OAC. One distribution, two origins on the same bucket: default → `site/`
  (origin path `/site`), `/data/*` → bucket root. PriceClass_100, HTTP/2+3, IPv6, HTTPS redirect.
- **Caching:** a custom cache policy honors each object's `Cache-Control` (default 60 s if absent).
  Upload contract: hashed assets `max-age=31536000, immutable`; `index.html` and
  `data/manifest.json` `max-age=60`; `data/<run_id>/*` immutable.
- **SPA routing:** CloudFront Function on the default behavior rewrites extension-less paths to
  `/index.html`; `/data/*` is not rewritten, and missing data files are real 404s.
- **Security headers:** HSTS (1 y, includeSubDomains), nosniff, frame DENY,
  strict-origin-when-cross-origin, strict CSP (`'self'` only; to be tuned in M3).
- **Custom domain:** ACM certificate in us-east-1, DNS-validated through Cloudflare (DNS only,
  grey cloud); attached in a second apply (`enable_custom_domain = true`).
- **Identities:** `dw-etl-exporter` (IAM user, write/delete/list under `data/` only, no keys in
  Terraform) for the M2 export; `claude-readonly` role (profile `alex-ro`) for routine reads.
- Runbook, outputs and rollback: [`infra/aws/README.md`](../infra/aws/README.md).

## M2: static data export (`dw-etl export`, `src/dw_etl/export/`)
Reads `mart.*` as `analyst_ro` in one `REPEATABLE READ` read-only snapshot and writes an
immutable run, then the manifest:

```
data/
  manifest.json                 Cache-Control: public, max-age=60        (written last; slim)
  <run_id>/                     Cache-Control: public, max-age=31536000, immutable
    manifest.json               full manifest: public fields + file list with bytes/sha256/rows
    public-manifest.json        copy of the slim public manifest (rollback source)
    headline.json               mv_outside_state_period, all rows incl. ALL rollups
    counties.json               fips5 -> [county_name, state_code]
    county_year/index.json      years (+ is_reliable_period, rows) and per-metric min/max
    county_year/<year>.json     mv_county_year_flood for one loss year
    county_period/index.json    periods (+ first/last year, is_open, rows) and per-metric min/max
    county_period/<period>.json mv_county_year_flood summed over a period's loss years: periods
                                all_1986_plus, 1986-89, then one per decade with data (1990s …
                                2020s, …; the headline's, src/dw_etl/export/periods.py); the one
                                holding the latest loss year is_open; same columns as county_year;
                                gap = any year
    declaration_lag.json        days from incident begin to declaration, flood-relevant DRs with
                                incidents in the five complete loss years before the latest:
                                count, median, p90 (percentile_cont, whole days)
    disasters/index.json        v_disaster_claims, flood-relevant only (+ relevance reason)
    disasters/<number>.json     mv_disaster_county_claims, only declarations with claims
    events.json                 mv_undeclared_flood_events, all statuses + default_filter
```

**Data contract** (schema_version 1; JSON Schemas in `src/dw_etl/export/schemas/`, TypeScript
types generated into `web/src/data/types.ts` by `python -m dw_etl.export.gen_ts`; a test fails
if they are stale):
- Tables are `{"columns": [...], "rows": [[...], ...]}`; the column list is the schema's `const`,
  so the order is fixed per schema version. `counties.json` is a map; the indexes are objects.
- **Money:** nominal US dollars, rounded half-up to whole dollars. **Shares:** exactly as the MVs
  publish them (percent, 1 dp), so the site shows the headline's numbers; `null` when the
  denominator is 0. **Dates:** `YYYY-MM-DD`; timestamps ISO 8601 UTC (`Z`).
- `data/manifest.json` (schema `manifest`, the one file every visit fetches first) is slim:
  `schema_version`, `run_id`, `generated_at`, `data_as_of` (from `v_data_freshness`: last
  successful transform + per dataset FEMA `lastRefresh`, last ingest, record counts).
  `data/<run_id>/manifest.json` (schema `run_manifest`) adds `files` (path relative to
  `data/<run_id>/`, bytes, sha256, rows; the two manifests themselves are not listed).
  `schema_version` stays 1: the run files are unchanged and the client never read `files`
  (the first run's fat public manifest is still valid for the client).
- The client reads `/data/manifest.json`, then `/data/<run_id>/<path>`; run files never change, so
  they are cached per run.
- `run_id` = `YYYYMMDDTHHMMSSZ-e<meta.etl_runs run_id>` when the run is logged, `-local` when it
  could not be (a workstation run as `analyst_ro`).

**Checks before anything is written** (any failure aborts; no files, no manifest):
1. Every file validates against its schema.
2. Reconciliation on the serialized bytes against independent SQL aggregates: county_year rows and
   sums per year and overall = `mv_county_year_flood`; county_period rows, sums and gap counts per
   period = the MV summed over the period's years (SQL); `declaration_lag.json` = the same
   percentiles from SQL (`percentile_cont`); disaster files = `mv_disaster_county_claims`
   per declaration and overall, and = `disasters/index.json` claims; events = the MV; headline
   rows = the MV, state rows sum to ALL/ALL, published 1-dp shares = shares recomputed from the
   file; every fips is in `counties.json`. Dollar sums may differ by ≤ $0.50 per row (rounding).
3. **Headline tolerance vs the last published export** (`src/dw_etl/export/tolerance.py`, all
   thresholds in one `Tolerance` block). The national rows (`state = 'ALL'`) of the new
   `headline.json` are compared with the `headline.json` of the run the live manifest points to
   (read through CloudFront on CT 220). Shares are recomputed to 2 dp from the file's counts and
   dollars:

   | row | each of the 4 shares (upper/lower × claims/dollars) | claims |
   |---|---|---|
   | ALL/ALL | ±0.5 pt | may not fall by more than 1% |
   | closed periods 1986-89, 1990s, 2000s, 2010s | ±0.5 pt | – |
   | open period (the decade of the latest loss year, e.g. 2020s) | ±2.0 pt (a large declared event can move it legitimately) | – |

   Since V009 (2026-12-06) no period is named in code: `headline.json` carries
   `latest_loss_year`, the open period is its decade (files without it: the latest period), and
   the pre-V009 name `2020-26` is compared as `2020s`. When a decade starts (first 2030 loss) its
   row is new, so that export exits 3 for review, and the 2020s fall to ±0.5 pt.

   A period row present in only one of the two exports also counts as a change. Outside
   tolerance: no files, no manifest, exit code **3**, and `meta.etl_runs` `failed` with the
   diff in `error` and `params.headline_diff`. After review, re-run with
   `--accept-headline-change` (it publishes and logs `params.headline_change_accepted`). An
   **empty destination** (no manifest) passes with a warning; a manifest whose headline can't be
   read (404, network, no GetObject and no public URL) **fails closed** the same way. A
   `--dry-run` runs the comparison too. State rows are not compared (too noisy).

**Run:**
```bash
# workstation (PG* env for the warehouse, AWS_PROFILE=alex; needs botocore[crt] for aws login)
dw-etl export --dest file:///tmp/floods-data --dry-run    # build + check, write nothing
dw-etl export --dest file:///path/to/web/public-data      # local, e.g. for the Vite dev server
AWS_PROFILE=alex dw-etl export --dest s3://floods-site-<account_id>/data
```
- `--force` exports even if the destination already holds the latest transform (otherwise the
  run is `skipped`: the current manifest's `data_as_of.last_successful_transform` equals
  `v_data_freshness`'s). `--keep N` (default 3). `--accept-headline-change` (see check 3).
- Reader: `DW_EXPORT_DSN` (default `user=analyst_ro`, rest from `PG*`). Run logging:
  `meta.etl_runs` with `source = 'export'` on the `PG*` connection (`etl_writer` on CT 220); it
  degrades to a warning when it can't write (as `analyst_ro`, which has no access to `meta`). No
  migration was needed: `source` is free text and the statuses are the existing ones.
  `rows_loaded` stays NULL and the transform's change check ignores `export` rows.
- **Nightly (CT 220):** `dw-etl-daily.sh` runs `dw-etl export --nightly` after the transform. It
  does nothing unless `DW_EXPORT_ENABLED=true`, and is `skipped` unless a new transform
  succeeded since the last export (so a failed export catches up the next night). A headline
  outside tolerance fails every night (exit 3) until someone runs `dw-etl export
  --accept-headline-change` by hand after reviewing the diff in `meta.etl_runs`. Needs, in
  `/etc/dw-etl.env` (root:etl 0640): `DW_EXPORT_DEST`, `DW_EXPORT_PUBLIC_MANIFEST_URL` (the
  exporter has no `GetObject`, so it reads the live manifest through CloudFront), the exporter's
  `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, `AWS_REGION=us-east-2`; plus a `pg_hba` line for
  `analyst_ro` from CT 220 and an `analyst_ro` entry in `~etl/.pgpass`; plus `pip install` of
  the new dependencies (`jsonschema`, `boto3`) in `/opt/etl/.venv`. See `dw-etl.env.example`.

**Prune:** after the manifest is written, delete run prefixes beyond the 3 newest (by the
timestamp in the run_id). The run the manifest points to (re-read after writing) is never
deleted. Only names matching the run_id pattern are touched; other keys under `data/` are left
alone. The S3 destination refuses any prefix outside `data/`.

**Rollback:** point the manifest back at an earlier run that still exists (`aws s3 ls
s3://floods-site-<account_id>/data/`). Each run carries a copy of its slim public manifest
(`data/<run_id>/public-manifest.json`), so it is one server-side copy with the manifest headers:
```bash
aws s3 cp s3://floods-site-<account_id>/data/<old_run_id>/public-manifest.json \
  s3://floods-site-<account_id>/data/manifest.json --profile alex \
  --metadata-directive REPLACE --content-type application/json --cache-control "public, max-age=60"
```
(The first run, `20261201T124017Z-local`, predates both copies.) The next export compares its
headline with the rolled-back run's, so a rollback across a real data change needs
`--accept-headline-change` on the next export.
Viewers switch within 60 s. **Set `DW_EXPORT_ENABLED=false` first**, or the next nightly export
writes a new manifest. Prune keeps whatever the manifest points to.

**First run (2026-12-01, workstation, `analyst_ro` → `s3://…/data`, profile `alex`):** run
`20261201T124017Z-local`, 1,757 files (1 manifest, headline, counties, county_year index + 64
years, disasters index + 1,687 declarations, events), 5.47 MB raw / 1.41 MB gzipped, upload 20 s.
Largest: `events.json` 1,236 KB (191 KB gzipped); `manifest.json` 226 KB (84 KB gzipped). Every
file is under the 500 KB gzipped target. Verified through `https://floods.alexkholland.dev`:
manifest 200 `public, max-age=60`; `headline.json` 200 `public, max-age=31536000, immutable`
(brotli from CloudFront), sha256 = manifest; a missing run file and `/data/missing.json` 404.

## M3: web skeleton (`web/`)
Vite 8 + React 19 + TypeScript 6.0 (typescript-eslint supports < 6.1) + React Router 8, ESLint,
Vitest; Observable Plot for charts. Runbook: [`web/README.md`](../web/README.md).
- **Data client:** `/data/manifest.json`, then `/data/<run_id>/<path>`, each file fetched once
  per run; on a 404 the manifest is re-read once (the run was pruned while a tab stayed open).
  The manifest is trusted for 5 minutes, then re-read on the next call (a failed re-read keeps
  the last good one). The footer re-checks it on every navigation and when the tab becomes
  visible again, so a tab left open across a nightly export shows the new "Data as of" date.
  `runManifest()` reads the run's full manifest (file list, checksums) when needed.
- **Pages:** Home (lead sentence with the lower–upper range for claims and dollars since 1986;
  period range chart with its data table; state table sortable, small cells greyed, period
  selector; "how to read this"), Methodology (from the vault note), the M4 pages (below; nav
  links behind `SHOW_M4_PAGES` in `web/src/lib/site.ts`, now true); 404 page. Footer: data date from the manifest, FEMA attribution
  and disclaimer, byline. The GitHub link appears once `REPO_PUBLIC` is true (`web/src/lib/site.ts`, M5).
- **Build (2026-12-01):** main chunk 346 KB (109 KB gzipped), chart chunk (Plot + d3, lazy)
  277 KB (93 KB gzipped), CSS 5 KB.
- **CSP finding:** the production CSP needs **no relaxation**. Observable Plot appends a
  `<style>` element to every SVG, which `style-src 'self'` blocks (`style-src-elem`; verified
  with a control build: 2 violations on the home page). The app removes it before the SVG is
  attached and ships the same rules in `styles.css`; Plot's other styles go through CSSOM, which
  CSP doesn't restrict. `npm run csp-check` (headless Chrome against `npm run preview`, which
  sends the production headers) reports no console errors, violations or failed requests on
  `/`, `/methodology`, `/map`, `/disasters`, `/undeclared-floods` and a 404 route, including
  while hovering the chart. No Terraform change.
- **Deploy:** `web/scripts/deploy.sh` (written, not yet run): hashed assets immutable,
  `index.html` `max-age=60` uploaded last, never touches `data/`, `--dry-run`. Rollback:
  re-upload the saved previous `index.html`.

## M4: map, disasters, undeclared floods (`web/`)
Built on the **existing export contract** (schema_version 1, no exporter change, no re-export
needed): `county_year/index.json` + `<year>.json`, `county_period/index.json` + `<period>.json`,
`declaration_lag.json`, `counties.json`, `disasters/index.json` +
`<number>.json`, `events.json`. Details and the map internals: [`web/README.md`](../web/README.md) → Maps.
- **`/map`:** county choropleth (canvas, d3-geo `geoAlbersUsa`, us-atlas 2017 counties bundled
  as a hashed asset). Metrics (`metric=`): **share outside, lower bound** (`lower`, default)
  and upper bound (`upper`) on a fixed 0–100% scale (one-hue blue, 6 bins); total claims
  (`claims`) and dollars outside, lower bound (`dollars`), on log-decade scales fixed from the
  index. **View** (`view=`): **Period** (default; `period=`, default `all_1986_plus`, labelled
  with its actual years, e.g. "1986–2026, all years (2026 to date)"; the headline's periods as
  options; count scales fixed over all periods) or **Single year** (`view=year&year=`): slider
  1978 → latest with play/pause, default the latest complete year. A link with `year=` and no
  `view=` opens the year view (links from before the period view); without period files (an
  export older than 2026-12-02) the map offers the year view only. The latest year has a note on
  why it reads high (see below); the open period (the 2020s) a matching note (its shares with and
  without the latest year, the declaration lag from `declaration_lag.json`), all years a
  one-line note; years before 1986 dashed on the
  scale and badged "less reliable"; county-years with < 10 claims grey (no share); designation-
  gap county-years hatched. Tooltip on hover and keyboard focus; selected-county panel; "Top 20
  counties" for the active metric (shares: only counties with ≥ 25 claims in the year, or ≥ 100
  in the period view, said on the page; "designation gap" tag); "Not on the map": territories
  and areas without a 2017 county boundary (e.g. former Alaska census areas) in a table, named
  once when the area is named like its territory ("Guam").
  Adjacent years prefetched. Deep links `/map?view=period&period=2020s&metric=lower` (old `period=2020-26` links still open the 2020s),
  `/map?view=year&year=2017&metric=lower&county=48201`.
- **Provisional note:** one line in the home page's "How to read this" and Methodology §10
  ("The latest years are provisional"): median / p90 declaration lag and "roughly the last N
  months" (N = p90 in months) from `declaration_lag.json`, so they follow the data.
- **`/disasters`:** the flood-relevant declarations with matched claims (1,687 of 2,740),
  searchable (number, title, state), filterable by state, type and declaration year, sortable
  by claims, $, date and number; shows the relevance reason. 50 rows, then "show more".
- **`/disasters/:number`:** header (number, type, title, state, incident period, declared date,
  relevance reason, link to fema.gov/disaster/<n>), totals, county map zoomed to the affected
  state(s) shaded by matched claims, county table (links to the map at that year).
- **`/undeclared-floods`:** explainer (event = ≥ 10 outside claims, one county, one day; why
  designation-gap rows need caution, Orleans / DR-1049); default `outside_undeclared` and loss
  year ≥ 1986, sorted by claims; toggles for "declared elsewhere in the state" and pre-1986;
  state filter; nearest county flood declaration linked, with "Days to nearest declaration"
  and whether the loss came before or after its incident period; "designation gap" and
  "before 1986" tags next to the county; a "Declared elsewhere in the state" column (linked
  declaration) only when that toggle is on. Declaration codes never wrap (`nowrap`).
- **Bundle (2026-12-02):** main chunk 350 KB (110.6 KB gzipped; was 346 / 109), per-route chunks
  5–11 KB, shared map code 10.5 KB, d3-geo 34 KB (12.5 KB gzipped, shared with Plot), Plot chunk
  243 KB (81 KB gzipped), county geometry 842 KB (260 KB gzipped, map pages only).
- **Checks:** `npm run csp-check` clean on every route (incl. map hover): **no CSP change**.
  `npm run a11y`: 0 axe violations on 14 routes × light/dark × 375/1280 px, no page overflow,
  keyboard drive of map and slider OK.

**The open year (2026) reads high: checked 2026-12-02, no rule or data defect.** Nationally
2026 is 57.3–62.1% outside (11,166 claims; 4,230 matched, 533 declared elsewhere in the state,
6,403 undeclared), not 100%; single counties show 100% where only undeclared local floods
occurred (e.g. the New Jersey shore on 2026-09-26: Ocean 300 claims that day, nearest county
flood declaration 2021). Causes: (1) no large declared flood so far: low-claim years always read
high (2025 46.0–48.1% of 13,152; 2023 34.8%; 2014 69.0%; vs 2017 8.5% and 2024 8.9%);
(2) declaration lag: flood DRs come a median 62 days (p90 115) after the incident begins, and
half of 2026's outside claims (3,400 of 6,936) are from the last three months of data; (3) claims
reporting lag. 52 flood-relevant declarations with 2026 incidents exist, 50 with county
designations; the 6 without an end date don't affect matching yet (begin + 30 days is after the
data). The 2020-26 headline includes it: lower/upper 20.71 / 22.99% of claims (2020–24 alone:
17.89 / 20.08%; 2020–25: 19.23 / 21.41%), dollars 7.52 / 8.25% — the "(to date)" label covers it,
and later declarations would lower it within the ±2.0 pt open-period tolerance.

## M5: polish and publish
- **Meta:** per-route title, description, canonical URL and `noindex` for unknown routes
  (`usePageMeta`); static Open Graph / Twitter card tags in `index.html` with a 1200×630
  `og-image.png`; `robots.txt` and `sitemap.xml`; a not-found page with links to every section.
  All static files, so the CSP is unchanged (`npm run csp-check` clean).
- **Lighthouse** (13.7, local production build with production headers, 2026-12-02), before →
  after, performance (accessibility, best practices and SEO were 100 / 100 / 91 → 100 / 100 / 100
  everywhere; SEO's missing `robots.txt`):

  | route | mobile | desktop |
  |---|--:|--:|
  | `/` | 86 → 97 | 76 → 100 |
  | `/map` | 59 → 59 | 74 → 92 |
  | `/disasters` | 86 → 88 | 76 → 100 |
  | `/disasters/4332` | 63 → 77 | 75 → 99 |
  | `/undeclared-floods` | 61 → 75 | 68 → 92 |
  | `/methodology` | 100 → 100 | 100 → 100 |

  The fix was layout shift (CLS up to 0.98): the footer was pushed below the fold when a page's
  data replaced "Loading…" (`main { min-height: 100vh }`), and the declaration map now reserves
  its space. Not fixed (not cheap): mobile LCP/TBT on `/map` (842 KB county geometry, parsed on
  the main thread) and `/undeclared-floods` (`events.json`, 1.2 MB raw / 195 KB gzipped, before
  the first rows render), measured under Lighthouse's simulated slow 4G.
- **Repo:** README rewrite, [`decisions.md`](decisions.md), [`how-it-was-built.md`](how-it-was-built.md),
  [`dev-brain/`](dev-brain/README.md) (curated copies of the design notes), MIT `LICENSE`,
  GitHub Actions CI (ruff, pytest, web lint/typecheck/test/build, gitleaks; actions pinned by
  SHA; no cloud credentials), `infra/local/bootstrap.sql` and `npm run data:live` for running
  without the homelab.
- **Public flag:** `REPO_PUBLIC` in `web/src/lib/site.ts` gates the footer's GitHub link and the
  Methodology "About" section. It is true since the repository went public (2026-12-03).

## Milestones
| | Scope |
|---|---|
| M0 | Scaffolding and guardrails (this stub, repo layout, secret scanning, AWS conventions) |
| M1 | Terraform infra: S3, CloudFront, ACM, DNS |
| M2 | Export step: mart → static files → S3 |
| M3 | React skeleton + headline + methodology page |
| M4 | Map, state/county drill-down, events list (PR `phase3/m4-explore`) |
| M5 | Polish + public repo (PR `phase3/m5-publish`) |

## Open decisions
- Data access: static export only, or an API over `mart` as `analyst_ro` for drill-down.
