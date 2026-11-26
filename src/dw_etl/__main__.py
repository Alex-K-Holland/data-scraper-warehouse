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
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    # Turn systemd's SIGTERM into an exception so the run is marked failed and stays resumable.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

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


if __name__ == "__main__":
    sys.exit(main())
