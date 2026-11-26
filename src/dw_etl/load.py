"""Staging loader: hashing, per-page upserts, run tracking, resume, snapshot pruning."""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from .client import OpenFemaClient
from .models import Dataset

log = logging.getLogger(__name__)

WATERMARK_OVERLAP = timedelta(days=1)
MIN_SNAPSHOT_RATIO = 0.99   # completed snapshot must cover this share of the catalog recordCount
PRUNE_MIN_RATIO = 0.95      # never prune if the new snapshot is under this share of the previous


def canonical_json(record: dict) -> str:
    # NUL is legal JSON but not storable in jsonb.
    text = json.dumps(record, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return _strip_nul(record) if "\\u0000" in text else text


def _strip_nul(record: dict) -> str:
    def clean(v):
        if isinstance(v, str):
            return v.replace("\x00", "")
        if isinstance(v, dict):
            return {clean(k): clean(x) for k, x in v.items()}
        if isinstance(v, list):
            return [clean(x) for x in v]
        return v
    return json.dumps(clean(record), sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def record_hash(canonical: str) -> str:
    return hashlib.sha256(canonical.encode()).hexdigest()


def validate(ds: Dataset, records: list[dict]) -> tuple[list[tuple[str, str, str]], int]:
    """Return ([(source_id, hash, canonical_json)], reject_count), de-duplicated on id."""
    rows: dict[str, tuple[str, str, str]] = {}
    rejects = 0
    for rec in records:
        try:
            ds.model.model_validate(rec)
        except ValidationError as exc:
            rejects += 1
            errs = "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()[:3])
            if rejects <= 5:
                log.warning("reject %s id=%s: %s", ds.entity, rec.get("id"), errs)
            continue
        text = canonical_json(rec)
        sid = str(rec["id"])
        rows[sid] = (sid, record_hash(text), text)
    return list(rows.values()), rejects


UPSERT = """
INSERT INTO staging.openfema_raw AS t (dataset, source_id, record_hash, payload, run_id)
SELECT %(dataset)s, source_id, record_hash, payload, %(run_id)s FROM _page
ON CONFLICT (dataset, source_id) DO UPDATE
   SET payload = excluded.payload, record_hash = excluded.record_hash,
       run_id = excluded.run_id, last_seen_at = now()
 WHERE t.record_hash <> excluded.record_hash
"""


def upsert_page(cur: psycopg.Cursor, ds: Dataset, run_id: int, rows, track_seen: bool) -> int:
    cur.execute("CREATE TEMP TABLE IF NOT EXISTS _page (source_id text, record_hash text, "
                "payload jsonb) ON COMMIT DELETE ROWS")
    with cur.copy("COPY _page FROM STDIN") as copy:
        for row in rows:
            copy.write_row(row)
    cur.execute(UPSERT, {"dataset": ds.entity, "run_id": run_id})
    changed = cur.rowcount
    if track_seen:
        cur.execute("INSERT INTO staging.openfema_seen (run_id, source_id) "
                    "SELECT %s, source_id FROM _page ON CONFLICT DO NOTHING", (run_id,))
    return changed


def archive_page(raw_dir: Path | None, ds: Dataset, run_id: int, skip: int, raw: bytes) -> None:
    if raw_dir is None:
        return
    target = raw_dir / ds.name / str(run_id)
    target.mkdir(parents=True, exist_ok=True)
    final = target / f"page_{skip:09d}.json.gz"
    tmp = final.with_suffix(".tmp")
    with gzip.open(tmp, "wb", compresslevel=6) as fh:
        fh.write(raw)
    os.replace(tmp, final)


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def try_lock(conn: psycopg.Connection, name: str) -> bool:
    """Session advisory lock: released automatically if the process dies."""
    ok = conn.execute("SELECT pg_try_advisory_lock(hashtext('dw_etl'), hashtext(%s))",
                      (name,)).fetchone()[0]
    conn.commit()
    return ok


def get_watermark(conn, ds: Dataset) -> datetime | None:
    row = conn.execute("SELECT last_refresh FROM meta.watermarks WHERE dataset = %s",
                       (ds.entity,)).fetchone()
    conn.commit()
    return row[0] if row else None


def _find_resumable(conn, ds: Dataset, key: dict):
    """Latest run with the same key if it never succeeded. Caller holds the lock, so a
    'running' row here is an orphan of a killed process."""
    row = conn.execute(
        "SELECT run_id, status, rows_loaded, params FROM meta.etl_runs "
        "WHERE source=%s AND params @> %s ORDER BY run_id DESC LIMIT 1",
        (ds.entity, Jsonb(key))).fetchone()
    return row if row and row[1] != "success" and not row[3].get("no_resume") else None


def run(conn: psycopg.Connection, client: OpenFemaClient, ds: Dataset, *, full: bool,
        max_pages: int | None = None, raw_dir: Path | None = None) -> str:
    if not try_lock(conn, ds.entity):
        log.warning("%s: another run holds the lock, skipping", ds.entity)
        return "skipped"

    watermark = get_watermark(conn, ds)
    info = client.dataset_info(ds.entity, ds.version)
    refresh = info["lastDataSetRefresh"]
    refresh_dt = datetime.fromisoformat(refresh)

    if not full and watermark is None:
        full = True
        log.info("%s: no watermark, doing a full load", ds.entity)
    if not full and not ds.has_last_refresh:
        if refresh_dt <= watermark:
            log.info("%s: dataset unchanged since %s, nothing to do", ds.entity, refresh)
            conn.execute("INSERT INTO meta.etl_runs (source, status, finished_at, rows_loaded, "
                         "params) VALUES (%s,'success',now(),0,%s)",
                         (ds.entity, Jsonb({"mode": "incremental", "unchanged": refresh})))
            conn.commit()
            return "success"
        full = True  # reloaded upstream: ids are reassigned, only a new snapshot is correct

    flt = None
    if not full:
        flt = f"lastRefresh gt '{_iso(watermark - WATERMARK_OVERLAP)}'"
    key = {"mode": "full" if full else "incremental", "filter": flt, "max_pages": max_pages,
           # a resumed skip offset is only meaningful against the same upstream snapshot
           "snapshot": refresh if not ds.has_last_refresh else None}
    track_seen = full and max_pages is None

    prev = _find_resumable(conn, ds, key) if max_pages is None else None
    if prev:
        run_id, _, loaded, params = prev
        loaded = loaded or 0
        conn.execute("UPDATE meta.etl_runs SET status='running', finished_at=NULL, error=NULL "
                     "WHERE run_id=%s", (run_id,))
        log.info("%s: resuming run %s at skip=%s", ds.entity, run_id, params.get("next_skip", 0))
    else:
        params = {**key, "next_skip": 0, "rejects": 0, "records": 0, "max_last_refresh": None}
        loaded = 0
        run_id = conn.execute("INSERT INTO meta.etl_runs (source, status, rows_loaded, params) "
                              "VALUES (%s,'running',0,%s) RETURNING run_id",
                              (ds.entity, Jsonb(params))).fetchone()[0]
    # Runs abandoned by a killed process cannot still be running: we hold the lock.
    conn.execute("UPDATE meta.etl_runs SET status='failed', finished_at=now(), "
                 "error='orphaned: process died' WHERE source=%s AND status='running' "
                 "AND run_id<>%s", (ds.entity, run_id))
    conn.commit()
    log.info("%s: run %s started (%s)", ds.entity, run_id, key)

    try:
        for page in client.pages(ds.path, ds.entity, filter=flt, start_skip=params["next_skip"],
                                 max_pages=max_pages):
            archive_page(raw_dir, ds, run_id, page.skip, page.raw)
            rows, rejects = validate(ds, page.records)
            with conn.cursor() as cur:
                changed = upsert_page(cur, ds, run_id, rows, track_seen)
            loaded += changed
            params["next_skip"] = page.skip + len(page.records)
            params["records"] += len(page.records)
            params["rejects"] += rejects
            if ds.has_last_refresh:
                newest = max(r["lastRefresh"] for r in page.records)
                params["max_last_refresh"] = max(filter(None, [params["max_last_refresh"], newest]))
            conn.execute("UPDATE meta.etl_runs SET rows_loaded=%s, params=%s WHERE run_id=%s",
                         (loaded, Jsonb(params), run_id))
            conn.commit()
            log.info("%s run %s: skip=%d records=%d changed=%d rejects=%d", ds.entity, run_id,
                     page.skip, len(page.records), changed, rejects)

        if track_seen:
            _complete_snapshot(conn, client, ds, run_id, refresh, params)
        if max_pages is None:
            mark = params["max_last_refresh"] if ds.has_last_refresh else refresh
            if mark:
                conn.execute(
                    "INSERT INTO meta.watermarks (dataset, last_refresh) VALUES (%s,%s) "
                    "ON CONFLICT (dataset) DO UPDATE SET updated_at=now(), last_refresh="
                    "greatest(watermarks.last_refresh, excluded.last_refresh)", (ds.entity, mark))
        conn.execute("UPDATE meta.etl_runs SET params=%s WHERE run_id=%s", (Jsonb(params), run_id))
        conn.execute("UPDATE meta.etl_runs SET status='success', finished_at=now(), "
                     "rows_loaded=%s WHERE run_id=%s", (loaded, run_id))
        conn.commit()
        log.info("%s: run %s success, %d rows changed", ds.entity, run_id, loaded)
        return "success"
    except BaseException as exc:
        conn.rollback()
        # Keep the last *committed* next_skip/rows_loaded: in-memory values may include a page
        # that was just rolled back, and resuming from them would skip it.
        conn.execute("UPDATE meta.etl_runs SET status='failed', finished_at=now(), error=%s, "
                     "params = params || %s WHERE run_id=%s",
                     (f"{type(exc).__name__}: {exc}"[:2000],
                      Jsonb({"no_resume": True} if params.get("no_resume") else {}), run_id))
        conn.commit()
        raise


def _complete_snapshot(conn, client, ds: Dataset, run_id: int, refresh: str, params: dict) -> None:
    """After a full load, retire rows from superseded snapshots.

    OpenFEMA ids are not stable across dataset reloads, so without this every reload would
    leave the old copy of each record behind. Guarded so that a short or shifting read
    never deletes anything."""
    info = client.dataset_info(ds.entity, ds.version)
    if not ds.has_last_refresh and info["lastDataSetRefresh"] != refresh:
        params["no_resume"] = True
        raise RuntimeError(f"{ds.entity} was reloaded upstream mid-run; rerun needed")
    seen = conn.execute("SELECT count(*) FROM staging.openfema_seen WHERE run_id=%s",
                        (run_id,)).fetchone()[0]
    expected = info.get("recordCount") or 0
    if seen + params["rejects"] < MIN_SNAPSHOT_RATIO * expected:
        params["no_resume"] = True
        raise RuntimeError(f"{ds.entity}: only {seen} of {expected} catalog records read")
    stale_where = ("t.dataset=%s AND NOT EXISTS (SELECT 1 FROM staging.openfema_seen s "
                   "WHERE s.run_id=%s AND s.source_id=t.source_id)")
    stale = conn.execute(f"SELECT count(*) FROM staging.openfema_raw t WHERE {stale_where}",
                         (ds.entity, run_id)).fetchone()[0]
    previous = _previous_snapshot_rows(conn, ds, run_id)
    if stale and not prune_allowed(seen, previous):
        # Keep everything; params["snapshot_rows"] stays unset so the next full load is
        # still compared against the last snapshot that was accepted.
        params["prune_refused"] = {"stale": stale, "seen": seen, "previous": previous}
        log.warning("%s: NOT pruning %d stale rows: new snapshot has %d rows, under %.0f%% of "
                    "the previous %d", ds.entity, stale, seen, PRUNE_MIN_RATIO * 100, previous)
    else:
        if stale:
            conn.execute(f"DELETE FROM staging.openfema_raw t WHERE {stale_where}",
                         (ds.entity, run_id))
            params["pruned"] = stale
            log.info("%s: pruned %d superseded rows (previous snapshot %d, new %d)",
                     ds.entity, stale, previous, seen)
        params["snapshot_rows"] = seen
    conn.execute("DELETE FROM staging.openfema_seen WHERE run_id=%s", (run_id,))


def prune_allowed(seen: int, previous: int) -> bool:
    """A new snapshot may replace the old one only if it is at least PRUNE_MIN_RATIO its size."""
    return seen >= PRUNE_MIN_RATIO * previous


def _previous_snapshot_rows(conn, ds: Dataset, run_id: int) -> int:
    """Row count of the last accepted snapshot. Before any run recorded one, fall back to the
    staging rows that already existed when this run started."""
    row = conn.execute(
        "SELECT (params->>'snapshot_rows')::bigint FROM meta.etl_runs WHERE source=%s "
        "AND status='success' AND params ? 'snapshot_rows' AND run_id<>%s "
        "ORDER BY run_id DESC LIMIT 1", (ds.entity, run_id)).fetchone()
    if row:
        return row[0]
    return conn.execute(
        "SELECT count(*) FROM staging.openfema_raw WHERE dataset=%s AND first_seen_at < "
        "(SELECT started_at FROM meta.etl_runs WHERE run_id=%s)", (ds.entity, run_id)).fetchone()[0]
