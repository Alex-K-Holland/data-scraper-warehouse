from __future__ import annotations

import argparse
import logging
import os
import signal
import sys
from pathlib import Path

import psycopg

from .client import OpenFemaClient
from .load import run
from .models import DATASETS
from .transform import run_transforms


def _positive(v: str) -> int:
    n = int(v)
    if n < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return n


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="dw_etl")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--dataset", choices=DATASETS, required=True)
    mode = r.add_mutually_exclusive_group()
    mode.add_argument("--full", action="store_true")
    mode.add_argument("--incremental", action="store_true", help="default")
    r.add_argument("--max-pages", type=_positive)
    t = sub.add_parser("transform")
    t.add_argument("--force", action="store_true",
                   help="run even if no ingestion run changed staging since the last transform")
    e = sub.add_parser("export", help="mart.* -> static JSON (data/<run_id>/ + manifest.json)")
    e.add_argument("--dest", default=os.environ.get("DW_EXPORT_DEST"),
                   help="s3://bucket/data or file:///path (default: $DW_EXPORT_DEST)")
    e.add_argument("--force", action="store_true",
                   help="export even if the destination already holds the latest transform")
    e.add_argument("--nightly", action="store_true",
                   help="do nothing unless DW_EXPORT_ENABLED is true (for dw-etl-daily.sh)")
    e.add_argument("--keep", type=_positive, default=3, help="run prefixes to keep (default 3)")
    e.add_argument("--accept-headline-change", action="store_true",
                   help="publish even if the national headline moved outside the tolerances "
                        "(export/tolerance.py) vs the last published export; after review only")
    e.add_argument("--dry-run", action="store_true",
                   help="read, build, validate and reconcile; write nothing")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    # Turn systemd's SIGTERM into an exception so the run is marked failed and stays resumable.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

    if args.cmd == "export":
        return export_main(args)

    # Connection comes from PG* env vars + ~/.pgpass; no credentials here.
    with psycopg.connect("", application_name="dw_etl") as conn:
        if args.cmd == "transform":
            run_transforms(conn, force=args.force)
        else:
            ds = DATASETS[args.dataset]
            raw = os.environ.get("DW_RAW_DIR")
            run(conn, OpenFemaClient(min_interval=ds.min_interval), ds, full=args.full,
                max_pages=args.max_pages, raw_dir=Path(raw) if raw else None)
    return 0


def _truthy(v: str | None) -> bool:
    return (v or "").strip().lower() in ("1", "true", "yes", "on")


def export_main(args) -> int:
    log = logging.getLogger("dw_etl.export")
    if args.nightly and not _truthy(os.environ.get("DW_EXPORT_ENABLED")):
        log.info("export: DW_EXPORT_ENABLED is not true, nothing to do")
        return 0
    if not args.dest:
        log.error("export: no destination (--dest or DW_EXPORT_DEST)")
        return 2
    from .export import run_export
    from .export.dest import parse_dest
    from .export.tolerance import HeadlineChangeError
    from .load import try_lock

    dest = parse_dest(args.dest, public_manifest_url=os.environ.get("DW_EXPORT_PUBLIC_MANIFEST_URL"))
    # Reads mart.* as analyst_ro (DW_EXPORT_DSN, default: the PG* env with user=analyst_ro);
    # logs to meta.etl_runs on the ETL's own connection (PG* env, etl_writer on CT 220).
    read_dsn = os.environ.get("DW_EXPORT_DSN", "user=analyst_ro")
    with psycopg.connect(read_dsn, application_name="dw_etl export") as rconn:
        if not try_lock(rconn, "export"):
            log.warning("another export holds the lock, skipping")
            return 0
        log_conn = None
        if not args.dry_run:
            try:
                log_conn = psycopg.connect("", application_name="dw_etl export log")
            except psycopg.Error as exc:
                log.warning("run logging unavailable (%s)", str(exc).splitlines()[0])
        try:
            res = run_export(rconn, dest, log_conn=log_conn, force=args.force, keep=args.keep,
                             accept_headline_change=args.accept_headline_change,
                             dry_run=args.dry_run)
        except HeadlineChangeError as exc:
            log.error("export: %s", exc)
            return 3
        finally:
            if log_conn is not None:
                log_conn.close()
    if res.status == "success" and res.largest:
        p, b, gz = res.largest
        log.info("export %s: %d files, %d bytes (%d gzipped); largest %s %d bytes (%d gzipped)%s",
                 res.run_id, res.files, res.bytes, res.gzip_bytes, p, b, gz,
                 f"; pruned {', '.join(res.pruned)}" if res.pruned else "")
    return 0


if __name__ == "__main__":
    sys.exit(main())
