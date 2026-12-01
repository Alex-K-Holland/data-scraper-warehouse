"""`dw-etl export`: mart.* -> immutable data/<run_id>/ files -> data/manifest.json (last).

Order: read one snapshot -> build -> schema-validate every file -> reconcile -> upload run files
-> upload the manifest -> prune old runs. Nothing is written if validation or reconciliation
fails, so the manifest only ever points at a complete, checked run.
"""
from __future__ import annotations

import gzip
import hashlib
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime

from .build import (
    SCHEMA_VERSION,
    Snapshot,
    build_data_as_of,
    build_run_files,
    dumps,
    read_snapshot,
    row_count,
    schema,
    schema_for,
)
from .dest import Dest, select_prune
from .reconcile import ReconciliationError, reconcile

log = logging.getLogger(__name__)

GZIP_TARGET = 500 * 1024  # per file, gzipped


class ValidationError(Exception):
    pass


@dataclass
class Result:
    status: str  # success | skipped
    run_id: str | None = None
    files: int = 0
    bytes: int = 0
    gzip_bytes: int = 0
    largest: tuple[str, int, int] | None = None  # path, bytes, gzip bytes
    over_target: list[str] = field(default_factory=list)
    pruned: list[str] = field(default_factory=list)
    reason: str | None = None


def validate(name: str, payload: dict) -> None:
    from jsonschema import Draft202012Validator

    errors = sorted(Draft202012Validator(schema(name)).iter_errors(payload),
                    key=lambda e: list(e.absolute_path))
    if errors:
        raise ValidationError(
            f"{name}: {len(errors)} schema error(s); first: "
            f"{'/'.join(map(str, errors[0].absolute_path))}: {errors[0].message[:300]}")


def make_run_id(now: datetime, etl_run_id: int | None) -> str:
    return f"{now.astimezone(UTC):%Y%m%dT%H%M%SZ}-" + (
        f"e{etl_run_id}" if etl_run_id is not None else "local")


class RunLog:
    """meta.etl_runs logging (source 'export') on the ETL's own connection (etl_writer).
    Degrades to a warning when it can't write (e.g. a local run as analyst_ro), so logging never
    blocks an export. rows_loaded stays NULL and no params key is called 'pruned': the
    transform's skip check sums both over non-transform sources."""

    def __init__(self, conn):
        self.conn, self.run_id = conn, None

    def start(self) -> int | None:
        if self.conn is None:
            return None
        try:
            self.run_id = self.conn.execute(
                "INSERT INTO meta.etl_runs (source) VALUES ('export') RETURNING run_id").fetchone()[0]
            self.conn.commit()
        except Exception as e:  # noqa: BLE001 - any failure means "no logging"
            log.warning("run logging unavailable (%s); continuing without meta.etl_runs",
                        str(e).splitlines()[0])
            self._rollback()
            self.conn = None
        return self.run_id

    def finish(self, status: str, params: dict | None = None, error: str | None = None) -> None:
        if self.conn is None or self.run_id is None:
            return
        from psycopg.types.json import Jsonb

        try:
            self.conn.execute(
                "UPDATE meta.etl_runs SET status=%s, finished_at=now(), params=%s, error=%s "
                "WHERE run_id=%s", (status, Jsonb(params or {}), error, self.run_id))
            self.conn.commit()
        except Exception as e:  # noqa: BLE001
            log.warning("could not record export run %s: %s", self.run_id, e)
            self._rollback()

    def _rollback(self):
        try:
            self.conn.rollback()
        except Exception as e:  # noqa: BLE001
            log.debug("rollback after a logging failure failed: %s", e)


def prepare(snap: Snapshot, run_id: str, now: datetime,
            expected: dict | None) -> tuple[dict[str, bytes], bytes]:
    """Build, validate and reconcile. Returns (run files, manifest bytes) or raises."""
    payloads = build_run_files(snap)
    raw: dict[str, bytes] = {}
    for path, payload in payloads.items():
        validate(schema_for(path), payload)
        raw[path] = dumps(payload)
    errors = reconcile(raw, snap.totals, expected)
    if errors:
        raise ReconciliationError(errors)
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "run_id": run_id,
        "generated_at": now.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data_as_of": build_data_as_of(snap.freshness),
        "files": [{"path": p, "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest(),
                   "rows": row_count(payloads[p])} for p, b in raw.items()],
    }
    validate("manifest", manifest)
    return raw, dumps(manifest)


def stats(raw: dict[str, bytes], manifest: bytes, res: Result) -> None:
    allf = {**raw, "manifest.json": manifest}
    sizes = {p: (len(b), len(gzip.compress(b, 6))) for p, b in allf.items()}
    res.files = len(allf)
    res.bytes = sum(s[0] for s in sizes.values())
    res.gzip_bytes = sum(s[1] for s in sizes.values())
    big = max(sizes, key=lambda p: sizes[p][0])
    res.largest = (big, *sizes[big])
    res.over_target = sorted(p for p, s in sizes.items() if s[1] > GZIP_TARGET)


def run_export(read_conn, dest: Dest, *, log_conn=None, force: bool = False, keep: int = 3,
               expected: dict | None = None, dry_run: bool = False,
               now: datetime | None = None) -> Result:
    now = now or datetime.now(UTC)
    runlog = RunLog(None if dry_run else log_conn)
    etl_id = runlog.start()
    params: dict = {"dest": dest.url}
    try:
        snap = read_snapshot(read_conn)
        as_of = build_data_as_of(snap.freshness)["last_successful_transform"]
        params["data_as_of"] = as_of
        current = dest.get_manifest()
        if (not force and current
                and current.get("data_as_of", {}).get("last_successful_transform") == as_of):
            log.info("export: %s already holds the transform of %s (run %s); skipping "
                     "(use --force)", dest.url, as_of, current.get("run_id"))
            runlog.finish("skipped", {**params, "reason": "no new transform",
                                      "current_run": current.get("run_id")})
            return Result("skipped", run_id=current.get("run_id"), reason="no new transform")

        run_id = make_run_id(now, etl_id)
        params["run_id"] = run_id
        raw, manifest = prepare(snap, run_id, now, expected)
        res = Result("success", run_id=run_id)
        stats(raw, manifest, res)
        params.update(files=res.files, bytes=res.bytes, gzip_bytes=res.gzip_bytes,
                      largest=list(res.largest))
        for p in res.over_target:
            log.warning("export: %s is over the %d KB gzipped target", p, GZIP_TARGET // 1024)
        if dry_run:
            log.info("export (dry run): %d files, %d bytes, checks passed; nothing written",
                     res.files, res.bytes)
            return res

        # The run also carries a copy of its own manifest (not listed in `files`), so a rollback
        # is one copy: data/<old run>/manifest.json -> data/manifest.json.
        dest.put_run(run_id, {**raw, "manifest.json": manifest})
        dest.put_manifest(manifest)
        log.info("export: run %s -> %s (%d files, %.1f MB, %.1f MB gzipped)", run_id, dest.url,
                 res.files, res.bytes / 1e6, res.gzip_bytes / 1e6)

        # Prune: keep the `keep` newest runs and whatever the manifest points to now (re-read;
        # normally this run, but never delete a run someone pointed it back to).
        live = dest.get_manifest()
        protect = {run_id} | ({live["run_id"]} if live and live.get("run_id") else set())
        for old in select_prune(dest.list_runs(), keep=keep, protect=protect):
            n = dest.delete_run(old)
            res.pruned.append(old)
            log.info("export: pruned %s (%d objects)", old, n)
        params["pruned_runs"] = res.pruned
        runlog.finish("success", params)
        return res
    except BaseException as exc:
        runlog.finish("failed", params, f"{type(exc).__name__}: {exc}"[:2000])
        raise
