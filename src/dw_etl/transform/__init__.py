"""Run the numbered SQL files in order, one transaction per file."""
from __future__ import annotations

import logging
import time
from importlib.resources import files

import psycopg

from ..load import try_lock

log = logging.getLogger(__name__)


def run_transforms(conn: psycopg.Connection) -> str:
    if not try_lock(conn, "transform"):
        log.warning("another transform holds the lock, skipping")
        return "skipped"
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
