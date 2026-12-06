# Decisions

Short, ADR-style records of the decisions that shape the results and the system. Each entry has
its context, the decision, its consequences and links to the evidence. Figures are as of
2026-12-02. The design notes behind them are copied in [dev-brain/](dev-brain/README.md).

---

## 1. What counts as a flood disaster
**Status:** accepted 2026-11-30 (V005, refined in V007).

**Context.** The first matching rule paired a claim with *any* declaration designating its
county on the date of loss. An audit before the headline query
([match audit](dev-brain/match-audit-2026-11-30.md), `analytics/diagnostics/01–04`) found that
146,509 claims ($8.49 billion) were matched to COVID-19 (incident type *Biological*) declarations.
Those declarations designated every county and ran into 2023. For 110,653 of these claims, the
pandemic declaration had displaced a real flood declaration in the tie-break. The 2020–23 match
rate was 95.8%, against 72.7% with water-related declarations only.

**Decision.** A declaration is *flood-relevant* when it is a Major Disaster (DR) or an
Emergency (EM), never Fire Management (FM). It must also have either a water-related incident
type (Flood, Hurricane, Severe Storm, Coastal Storm, Tropical Storm or Depression, Typhoon,
Dam/Levee Break, Mud/Landslide, Tsunami) or a flood hazard named in its title. Titles that
describe an evacuation are excluded (V007): after Katrina, 41 host-state evacuation emergencies
carried the hurricane's incident type. Incident types live in a reference table
(`core.ref_incident_type`). An unknown type fails the transform until a migration classifies it.

**Consequences.** Matched claims dropped from 67.9% to 66.3% (dollars: 91.2% → 90.2%), and no
claim matches a Biological, FM or evacuation declaration any more. The rule has integration
tests (`tests/test_flood_matching.py`). Details:
[Flood-Relevant Matching Fix](dev-brain/flood-relevant-matching-fix.md),
[methodology §2](https://floods.alexkholland.dev/methodology#flood-relevant).

## 2. Headline figures start in 1986
**Status:** accepted 2026-11-30.

**Context.** In FEMA's early records, a flood declaration's incident start date is usually the
declaration date. That gives a zero-day incident period, which can't contain the flood. Of the
flood declarations through 1982, 86–100% have this; 26–45% in 1983–85; none in 1986–91
(`analytics/diagnostics/08_incident_date_reliability.sql`). As a result, 1978–82 claims match at
only 0.3–6%.

**Decision.** The headline uses losses from 1986 on, in periods 1986–89, then one per decade
(1990s, 2000s, 2010s, 2020s; until 2026-12-06 the last one was the fixed label 2020–26, see
"Year rollover" below). The 412,760 earlier claims ($2.2 billion) stay in the data, flagged
`is_reliable_period = false`. The map and the events list show them with a "less reliable"
marker.

**Consequences.** The site's headline is stable and well defined, and the excluded claims are
disclosed on the methodology page. Same-day declarations after 1986 (2.5%, mostly hurricanes
declared on landfall) have multi-day incident periods and are kept.

## 3. A lower and an upper bound
**Status:** accepted 2026-11-30 (V006, V007).

**Context.** Some counties have long stretches with no FEMA designation record of any kind.
Orleans Parish has none from 1978 to September 1998, so 11,863 Orleans claims from the May 1995
flood (DR-1049) are unmatched, although the neighbouring parishes are designated. A single
"outside" share would count such record gaps as undeclared floods.

**Decision.** The fact table splits unmatched claims into `outside_state_declared` (a
flood-relevant declaration was in effect elsewhere in the state) and `outside_undeclared` (none
in the state). The **upper bound** counts both, the **lower bound** only the undeclared.
Counties with at least 1,000 claims and 10 or more years without any designation record are
flagged as *designation gaps* (169 gaps in 155 counties). They are flagged, not filled.

**Consequences.** The headline is a range: 20.7–23.9% of claims and 6.8–7.8% of dollars since
1986. Gap county-years are hatched on the map and tagged in the events list. See
[Headline](dev-brain/headline-payouts-outside-declared-flood-disasters.md) and
[Website Marts](dev-brain/website-marts.md).

## 4. A static export instead of an API
**Status:** accepted 2026-12-01 (M2).

**Context.** The warehouse is a homelab Postgres, the system of record. The data changes at most
once a night. A public API would need an always-on service, a path from the internet into the
homelab, and its own hardening.

**Decision.** `dw-etl export` reads `mart` as the read-only role in one `REPEATABLE READ`
snapshot. It writes immutable JSON runs (`data/<run_id>/…`), then a 60-second-cached manifest
that points at the newest run. Each file has a JSON Schema, from which the TypeScript types are
generated. The export reconciles the serialized bytes against SQL totals before anything is
written. It keeps three runs, and a rollback is one copy of an earlier run's manifest.

**Consequences.** The site is static, so there is no server to run, scale or patch, and nothing
reaches the database. The largest file is about 200 KB gzipped, and drill-downs are limited to
what the export contains. See [docs/website.md](website.md#m2-static-data-export-dw-etl-export-srcdw_etlexport).

## 5. Terraform with a remote state bucket
**Status:** accepted 2026-11-30 (M1).

**Decision.** All AWS resources are Terraform in `infra/aws/`:
- **`bootstrap/`:** the versioned, encrypted state bucket, with `prevent_destroy`.
- **`main/`:** the private site bucket, CloudFront with OAC, response-header and cache policies,
  the SPA-routing function, the ACM certificate, the exporter IAM user and the read-only role.

The backends use partial configuration, so the account ID never appears in the repo. The custom
domain is applied in two phases (certificate first, alias after DNS validation). Every apply
follows a reviewed plan whose shape was agreed in advance (for example "1 to add, 1 to change,
0 to destroy"). A plan that differs is not applied.

**Consequences.** The infrastructure is reproducible and reviewable. One plan showed an
unexpected bucket-policy update, caused by a deferred data source, and was not applied. The
policy was moved to `jsonencode`, and the re-plan matched the agreed shape. See
[infra/aws/README.md](../infra/aws/README.md).

## 6. Least-privilege IAM, and no GitHub OIDC
**Status:** accepted 2026-12-01.

**Context.** An organization SCP limits the account to three Regions and denies
`iam:*Provider*`. That makes a GitHub Actions OIDC role impossible.

**Decision.**
- **Exporter:** a dedicated IAM user, `svc/dw-etl-exporter`, may only write, delete and list
  under `data/` in the site bucket. Its access key lives only in a root-owned `0640`
  environment file on the ETL host and is rotated every 90 days.
- **Reads:** routine reads, including the AI assistant's, use a read-only role (`ReadOnlyAccess`
  minus Terraform state objects).
- **Deploys:** site deploys run from the workstation (`web/scripts/deploy.sh`).
- **CI:** CI has no cloud credentials.

**Consequences.** A leaked exporter key could only change `data/`, which the export rewrites
each night. CI can't deploy. Deploys are manual, upload `index.html` last, and save a copy of
the previous one for rollback.

## 7. Headline tolerance guard
**Status:** accepted 2026-12-01.

**Context.** The nightly export publishes without a human in the loop. A bad FEMA reload or a
transform regression could silently change the site's headline.

**Decision.** Before writing, the export compares the new national rows with the published
run's (`src/dw_etl/export/tolerance.py`). Each of the four shares (claims and dollars, lower
and upper) may move at most ±0.5 points for ALL and the closed periods, and ±2.0 points for the
open period (the decade of the latest loss year). National claims may not fall by more than 1%.
Outside tolerance, nothing is written: the export exits 3 and logs the diff in `meta.etl_runs`. A person reviews it and
re-runs with `--accept-headline-change`. A published headline that can't be read fails closed.

**Consequences.** A large real event can block the nightly publish until reviewed. That trade
is deliberate, and the dead-man's switch (8) reports it.

## 8. A dead-man's switch for the nightly run
**Status:** accepted 2026-12-02.

**Decision.** `dw-etl-daily.sh` pings a healthchecks.io check at start, then on success, or on
failure with the failed steps and the last 10 KB of output. The check expects a ping daily at
03:30 UTC with a one-hour grace, so a run that never starts (host down, timer broken) alerts too.
The pinger (`infra/bin/hc-ping`) uses only the Python standard library, so it still works when
the ETL's environment is broken. It always exits 0, so monitoring can't fail the job, and it
never prints the ping URL.

**Consequences.** Failures arrive as alerts. The ping URL is treated like a credential and kept
only on the ETL host.

## 9. Year rollover: periods by decade, the open one from the data
**Status:** accepted 2026-12-06.

**Context.** The last headline period was the fixed label `2020-26` (V006), and the export, the
tolerance guard, the schemas and the site all named it. A 2027 loss would have been filed under
"2020-26", and the labels ("1986–2026") would have gone stale while the pipeline was paused.

**Decision.** V009 files loss years 1986+ under `1986-89`, then one period per decade (`2020s`,
`2030s`, …), computed from the year. Which period is open ("to date") is not stored: it is the
decade of the latest loss year, which `headline.json` now carries (`latest_loss_year`), and the
year ranges come from the data. One module (`src/dw_etl/export/periods.py`) and its TypeScript
twin (`web/src/lib/format.ts`) hold the rules. The old key `2020-26` is mapped to `2020s` on
read: by the headline guard (so the first export after V009 is compared figure by figure), by
the site (old exports) and by the map (old `?period=2020-26` links).

**Consequences.** No code change at a new year or decade. The first loss of a new decade adds a
period row, so that export stops for review (exit 3) and the previous decade becomes closed
(±0.5 pt). `core.dim_date` ends in 2035 (V001); extend it before then.
