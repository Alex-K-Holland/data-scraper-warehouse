# Scraping Targets

## OpenFEMA (verified against the live API 2026-11-25)
No API key. Base `https://www.fema.gov/api/open`. JSON API, so no HTML selectors.

| Dataset | Endpoint | Rows | Incremental field |
|---|---|---|---|
| Disaster declarations | `/v2/DisasterDeclarationsSummaries` | 70,607 | `lastRefresh` (updated ~every 20 min) |
| NFIP claims | `/v3/NfipClaims` | 2,731,064 | none per record; `lastDataSetRefresh` in `/v1/OpenFemaDataSets` (monthly reload) |

- **Old endpoint:** v2 `FimaNfipClaims` returns 404.
- **Paging:** `$top` (max 10,000) + `$skip` + `$orderby=id`. Stop on a short page. Unfiltered `$count` on claims returned 2,730,808, while the catalog `recordCount` and a filtered count both gave 2,731,064, so never page by `$count`.
- **Rate limits:** FEMA documents 100 requests / 5 min and 2 concurrent requests for NFIP claims. We use 3 s spacing for claims and 1 s for declarations. 429/5xx/timeouts are retried with backoff + jitter, honouring `Retry-After`.
- **User-Agent:** `data-scraper-warehouse/0.1 (OpenFEMA ETL; python-requests)`; no contact details.
- **`id` is not a stable key.** FEMA documents that ids may change on reload. Claim ids are one contiguous range (9196990–11928053), so expect every id to change on each monthly reload.
- **Claims `$filter` on `lastRefresh` returns HTTP 400** (field does not exist in v3).
- **Claims fields used:** `dateOfLoss`, `countyCode` (5-digit FIPS, null on ~62k claims; never malformed as of 2026-11-25), `state` (postal code; `UN` = unknown), `ratedFloodZone` (falls back to `floodZoneCurrent`), `occupancyType`, `causeOfDamage`, `waterDepth` (inches), `buildingDamageAmount`, `contentsDamageAmount`, `amountPaidOn{Building,Contents,IncreasedCostOfCompliance}Claim` (gross, not net), `total{Building,Contents}InsuranceCoverage`.
