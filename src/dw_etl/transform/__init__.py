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
LAST_TRANSFORM_AND_CHANGES = """
WITH last AS (
    SELECT run_id, status, started_at FROM meta.etl_runs
     WHERE source = 'transform' AND status <> 'skipped' ORDER BY run_id DESC LIMIT 1)
SELECT last.run_id, last.status,
       (SELECT coalesce(sum(coalesce(r.rows_loaded, 0)
                            + coalesce((r.params->>'pruned')::bigint, 0)), 0)
          FROM meta.etl_runs r
         WHERE r.source <> 'transform'
           AND coalesce(r.finished_at, 'infinity') > last.started_at)
  FROM last
"""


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
        conn.execute("UPDATE meta.etl_runs SET status='success', finished_at=now(), "
                     "rows_loaded=%s WHERE run_id=%s", (total, run_id))
        conn.commit()
        return "success"
    except BaseException as exc:
        conn.rollback()
        conn.execute("UPDATE meta.etl_runs SET status='failed', finished_at=now(), error=%s "
                     "WHERE run_id=%s", (f"{type(exc).__name__}: {exc}"[:2000], run_id))
        conn.commit()
        raise
