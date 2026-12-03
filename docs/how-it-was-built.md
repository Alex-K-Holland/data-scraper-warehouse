# How it was built

This project was built by one person working with an AI assistant (Anthropic's Claude). The
owner set the goals, made the judgment calls and reviewed every result. The assistant wrote most
of the code, SQL and documentation and ran the commands. This page describes how that worked,
the guardrails that kept it safe, and four cases where review caught something that would have
been wrong on the site.

## The workflow

**Planning and review in a Claude project (claude.ai).** Each phase started as a written plan
in a Claude project, for example "Phase 3 Plan: Website" with milestones M0–M5. The owner wrote
each instruction there: the scope, what was authorized, and what to report back. The assistant's
reports came back into the project for review. The decisions that shaped the results (which
declarations count, the 1986 cutoff, reporting a range) came out of those reviews.

**Execution in Claude Code.** The work itself ran in Claude Code on the owner's workstation:
- **Repository:** edits, tests, commits, branches and pull requests (`gh`). The owner merged.
- **Homelab:** SSH to the ETL container for deploys and runs; `psql` to the warehouse.
- **AWS:** the CLI and Terraform.

Instructions were concrete, for example: *"Branch `phase3/m5-publish`. AUTHORIZED: code/docs
changes, local builds and tests, read-only checks on CT 210/220 … NOT AUTHORIZED without my
explicit go: making the repo public, rewriting git history, deploying the site."* Each report
had to say what was done, what was verified and how, and what was left for the owner.

**An Obsidian vault as persistent memory.** Sessions don't share memory, so a vault folder
carried the state between them:
- **Backlog:** `tasks.md`, kept current as a standing instruction in `CLAUDE.md`.
- **Phase notes:** one per phase, with the decisions made and the evidence behind them.
- **Unattended logs:** a "Decisions while unattended" log for sessions that ran while the owner
  was away. Every judgment call made without the owner was written down for later review.

A new session read the vault and the repo docs first. Point-in-time copies of the main notes
are in [dev-brain/](dev-brain/README.md).

## Guardrails

The rules live in [`CLAUDE.md`](../CLAUDE.md), which Claude Code loads at the start of every
session, and in each instruction.

- **Read-only by default in AWS.** The assistant's default profile, `alex-ro`, assumes a
  read-only role (`ReadOnlyAccess` minus reading Terraform state). It can only act through the
  admin profile, and only for writes the current task explicitly authorizes.
- **Plan, then approve.** Terraform applies follow a reviewed `plan`. The expected shape is agreed
  before the plan is run, e.g. "exactly 1 to add, 1 to change, 0 to destroy". In M1, a plan
  showed an unexpected bucket-policy update, caused by a deferred data source. It was not
  applied: the policy was rewritten with `jsonencode`, and the re-plan matched the agreed shape.
- **Explicit write authorizations for unattended runs.** Long sessions ran while the owner was
  away, under a written list of allowed and forbidden actions. When an action wasn't
  authorized, the session stopped there. For example, two `.bak` files containing configuration
  stayed in place, logged as "not deleted; not authorized", until a later instruction named
  them for deletion.
- **Stop and report on AccessDenied or an SCP denial.** Never work around a guardrail with
  another Region, role or service.
- **Secrets are never printed, logged or written down.**
  - **Exporter key:** the output of `create-access-key` was piped over SSH straight into the
    environment file on the ETL host. The key never appeared in a terminal.
  - **Ping URL:** the healthchecks ping URL was appended over stdin, so it never appeared in a
    command line.
  - **Account ID:** kept out of the repo through partial backend configuration.
  - **Commits:** a gitleaks pre-commit hook ([`.githooks/pre-commit`](../.githooks/pre-commit))
    scans every commit, and CI scans the full history.
- **Least-privilege tools.** The Proxmox MCP server uses an auditor token with read-only access
  to the homelab. Every migration starts with `SET ROLE dw_owner`, and the export reads as
  the read-only database role.
- **Verify, then report.** "Done" meant checked against the live system, for example:
  - row counts and sums reconciled to the cent;
  - MV contents compared by md5 before and after a change;
  - the live site checked in headless Chrome for CSP violations;
  - a nightly run's exit code and journal lines inspected.

## Case studies: what review caught

### 1. COVID-19 declarations were capturing flood claims
Before writing the headline query, the owner suspected the matching rule was too broad, so a
read-only audit came first ([match audit](dev-brain/match-audit-2026-11-30.md)).
- **The problem:** the rule accepted any declaration type. COVID-19 declarations designated
  every county from 2020 to 2023, so they absorbed 146,509 flood claims ($8.49 billion).
- **The scale:** for 110,653 of those claims, the pandemic declaration had won the tie-break
  against a real flood declaration. 2020–23 looked 95.8% matched; the true figure was 72.7%.
- **The fix:** a flood-relevance rule (decision [1](decisions.md#1-what-counts-as-a-flood-disaster)),
  with integration tests in which a flood declaration beats an earlier COVID one.

### 2. Early incident dates that can't contain the flood
Match rates by decade showed 1978–82 claims matching at only 0.3–6%.
- **The cause:** a diagnostic (`analytics/diagnostics/08_incident_date_reliability.sql`) found
  that FEMA's early records usually set a flood declaration's incident start to the declaration
  date. That gives a zero-day window that can't contain the flood: 86–100% of flood declarations
  through 1982, none from 1986.
- **Why it mattered:** without the check, the headline would have counted 1970s claims as
  "outside" because of a recording practice, not because the floods were undeclared.
- **The fix:** headline figures start in 1986 (decision [2](decisions.md#2-headline-figures-start-in-1986)).

### 3. Katrina evacuation emergencies
A check of the flood-relevant list (`analytics/headline/05_evacuation_declarations.sql`) found
claims matched in states that Hurricane Katrina never reached.
- **The cause:** 41 host-state emergencies, declared in 2005 to shelter evacuees, carried the
  hurricane's incident type and matched 1,396 claims.
- **The fix:** titles describing an evacuation are now excluded (V007). The national shares
  moved by at most 0.04 points.
- **What was kept:** 43 pre-landfall hurricane emergencies were reviewed and kept, because they
  are legitimate declarations.

### 4. A migration that made the nightly refresh 100 times slower
V007 added the designation-gap flags. Its deploy log showed transform run 34 taking 16m37s,
against about 6 minutes before.
- **Finding the cause:** the transform logs seconds per materialized view, which pointed
  straight at it. `mv_county_year_flood` took 401 s to refresh, against 4 s before, because a
  correlated `EXISTS` re-ran the gap view for every row.
- **The fix:** V008 reads the view once (`WITH g AS MATERIALIZED` + `LEFT JOIN`). The refresh
  took 6.2 s and the whole transform 5m53s.
- **Verification:** before deploying, the new definitions were built into temp tables and
  compared with `EXCEPT ALL` both ways. After deploying, md5 fingerprints over the full contents
  of all four views were byte-identical to before.

## What this approach did and didn't do

The assistant was fast at the mechanical work: SQL, tests, Terraform, the React components,
the accessibility and CSP checks, and documentation. It also kept a detailed written record. The
judgment calls stayed with the owner: what counts as a flood disaster, where the reliable data
starts, whether to report a range. So did every irreversible step: merges, deploys, applies,
deleting files, making the repo public. The guardrails above make those steps explicit, and the
reports make them auditable.
