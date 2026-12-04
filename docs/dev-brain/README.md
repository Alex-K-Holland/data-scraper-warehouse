# dev-brain: design notes (point-in-time copies)

The project's working notes were kept in an Obsidian vault ("dev-brain") next to the repo. The
vault served as the persistent memory between working sessions: the task backlog, one note per
phase or investigation, and logs of the decisions made while the owner was away (see
[how-it-was-built.md](../how-it-was-built.md)). The repo holds the code and the authoritative
technical docs. The vault holds the reasoning: what was checked, what was found, and why each
call was made.

These are **copies taken on 2026-12-02** (tasks.md refreshed on 2026-12-03). They are not kept in sync with the vault, and later
changes are not reflected here. Where a note and the repo disagree, the repo
([architecture.md](../architecture.md), [website.md](../website.md),
[decisions.md](../decisions.md)) is current.

| Note | What it covers |
|---|---|
| [Match Audit 2026-11-30](match-audit-2026-11-30.md) | The audit that found COVID-19 declarations capturing flood claims |
| [Flood-Relevant Matching Fix](flood-relevant-matching-fix.md) | The flood-relevance rule, its judgment calls, and the incident-date analysis behind the 1986 cutoff |
| [Headline - Payouts Outside Declared Flood Disasters](headline-payouts-outside-declared-flood-disasters.md) | The headline query, its reconciliation, designation gaps, sensitivity checks |
| [Website Marts](website-marts.md) | The materialized views the site is built from, and the V007 → V008 performance fix |
| [Methodology](methodology.md) | Every rule and judgment call in one place (the site's methodology page was drafted from it) |
| [Phase 3 - Website](phase-3-website.md) | Milestones M0–M5, AWS setup logs, and the "Decisions while unattended" logs |
| [AWS Account](aws-account.md) | Account conventions, guardrails, service credentials (where they live, never their values) |
| [tasks.md](tasks.md) | The task backlog |

**Changes made for publication:**
- **Links:** Obsidian `[[wikilinks]]` became relative links, and file names became kebab-case.
- **Frontmatter:** reduced to a title, the snapshot date and the source path.
- **Removed:**
  - the AWS account ID (now `<account_id>`; it is not secret, but it stays out of the repo);
  - the account's sign-in method;
  - the phone (SMS) alert detail of the spend limit;
  - the owner's whereabouts during unattended sessions ("at work" became "away").
- **Not in these notes:** secrets of any kind (keys, passwords, tokens, the healthchecks ping
  URL). They never were in the vault, and they never were in the repo.

Commit hashes, PR numbers, run IDs and timings are as recorded at the time.
