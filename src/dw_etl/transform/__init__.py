"""Run the numbered SQL files in order, one transaction per file."""
from __future__ import annotations

import logging
import time
from importlib.resources import files

import psycopg
from psycopg.types.json import Jsonb

from ..load import try_lock

log = logging.getLogger(__name__)

# The last real (non-skipped) transform, and the staging rows changed by ingestion runs that
# were still unfinished when it started: a run that began before it but kept committing pages
# afterwards still counts. Pruned rows count too (a prune can delete with rows_loaded = 0).
# Export runs (source 'export') read mart only and never change staging.
LAST_TRANSFORM_AND_CHANGES = """
WITH last AS (
    SELECT run_id, status, started_at FROM meta.etl_runs
     WHERE source = 'transform' AND status <> 'skipped' ORDER BY run_id DESC LIMIT 1)
SELECT last.run_id, last.status,
       (SELECT coalesce(sum(coalesce(r.rows_loaded, 0)
                            + coalesce((r.params->>'pruned')::bigint, 0)), 0)
          FROM meta.etl_runs r
         WHERE r.source NOT IN ('transform', 'export')
           AND coalesce(r.finished_at, 'infinity') > last.started_at)
  FROM last
"""


# Every materialized view in mart, and whether it can be refreshed CONCURRENTLY (populated and has
# a plain unique index). Found at run time, so a new MV is refreshed without a code change, and
# before V006 is applied the step is a no-op.
MART_MVS = """
SELECT format('%I.%I', m.schemaname, m.matviewname),
       m.ispopulated AND EXISTS (
           SELECT 1 FROM pg_index i
            WHERE i.indrelid = format('%I.%I', m.schemaname, m.matviewname)::regclass
              AND i.indisunique AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL)
  FROM pg_matviews m
 WHERE m.schemaname = 'mart'
 ORDER BY m.matviewname
"""


def refresh_marts(conn: psycopg.Connection) -> dict[str, float]:
    """Refresh each mart MV in its own transaction (etl_writer holds MAINTAIN on them, V006).
    CONCURRENTLY keeps the MV readable during the refresh. Returns seconds per MV."""
    timings: dict[str, float] = {}
    mvs = conn.execute(MART_MVS).fetchall()
    conn.commit()
    for name, concurrently in mvs:
        t0 = time.monotonic()
        conn.execute("SET LOCAL work_mem = '128MB'")
        conn.execute(f"REFRESH MATERIALIZED VIEW {'CONCURRENTLY ' if concurrently else ''}{name}")
        conn.commit()
        timings[name] = round(time.monotonic() - t0, 1)
        log.info("refresh %s%s: %.1fs", name, " (concurrently)" if concurrently else "",
                 timings[name])
    return timings


def should_skip(last_status: str | None, changed: int) -> bool:
    """Skip only after a successful transform with no staging changes since. A failed or
    orphaned transform may have committed some files but not others, so it always reruns."""
    return last_status == "success" and changed == 0


def run_transforms(conn: psycopg.Connection, *, force: bool = False) -> str:
    if not try_lock(conn, "transform"):
        log.warning("another transform holds the lock, skipping")
        return "skipped"
    if not force:
        row = conn.execute(LAST_TRANSFORM_AND_CHANGES).fetchone()
        last_id, last_status, changed = row if row else (None, None, 0)
        if should_skip(last_status, changed):
            conn.execute("INSERT INTO meta.etl_runs (source, status, finished_at, rows_loaded, "
                         "params) VALUES ('transform', 'skipped', now(), 0, %s)",
                         (Jsonb({"reason": "no staging changes", "since_run": last_id}),))
            conn.commit()
            log.info("no staging changes since transform run %s, skipping (use --force to run)",
                     last_id)
            return "skipped"
        conn.commit()
    run_id = conn.execute("INSERT INTO meta.etl_runs (source) VALUES ('transform') "
                          "RETURNING run_id").fetchone()[0]
    conn.execute("UPDATE meta.etl_runs SET status='failed', finished_at=now(), "
                 "error='orphaned: process died' WHERE source='transform' AND status='running' "
                 "AND run_id<>%s", (run_id,))
    conn.commit()
    total = 0
    try:
        for f in sorted((p for p in files(__name__).iterdir() if p.name.endswith(".sql")),
                        key=lambda p: p.name):
            t0 = time.monotonic()
            conn.execute("SET LOCAL work_mem = '128MB'")
            cur = conn.execute(f.read_text())
            n = 0
            while True:
                # skip temp-table builds (SELECT n); count only real writes
                if (cur.statusmessage or "").startswith(("INSERT", "UPDATE", "DELETE")):
                    n += cur.rowcount
                if not cur.nextset():
                    break
            conn.commit()
            total += n
            log.info("transform %s: %d rows affected, %.1fs", f.name, n, time.monotonic() - t0)
        # Last step: the mart MVs, logged in this run's params. A failure here fails the run
        # (core is already committed), so the next nightly run redoes everything.
        timings = refresh_marts(conn)
        conn.execute("UPDATE meta.etl_runs SET status='success', finished_at=now(), "
                     "rows_loaded=%s, params=coalesce(params, '{}') || %s WHERE run_id=%s",
                     (total, Jsonb({"mart_refresh_s": timings}), run_id))
        conn.commit()
        return "success"
    except BaseException as exc:
        conn.rollback()
        conn.execute("UPDATE meta.etl_runs SET status='failed', finished_at=now(), error=%s "
                     "WHERE run_id=%s", (f"{type(exc).__name__}: {exc}"[:2000], run_id))
        conn.commit()
        raise
