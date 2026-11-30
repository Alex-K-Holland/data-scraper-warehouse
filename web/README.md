# web/ — public website (React SPA)

**Status: stub (Phase 3 M0).** No app yet; the skeleton arrives in M3.

A static single-page app that reads a published, pre-computed export of the warehouse's `mart`
views (no live database access from the browser). It shows the headline (claims and payouts
outside declared flood disasters, upper/lower bound by period), the methodology, and later a
map, state/county drill-down and the undeclared-event list.

Build output (`dist/`) and `node_modules/` are git-ignored. Plan: [`docs/website.md`](../docs/website.md).
