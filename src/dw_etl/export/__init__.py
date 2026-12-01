"""`dw-etl export`: mart.* -> immutable data/<run_id>/ files -> data/manifest.json (last).

Order: read one snapshot -> build -> schema-validate every file -> reconcile -> compare the
headline with the last published export (tolerance.py) -> upload run files -> upload the manifest
-> prune old runs. Nothing is written if any check fails, so the manifest only ever points at a
complete, checked run.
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
from .dest import PUBLIC_MANIFEST, Dest, select_prune
from .reconcile import ReconciliationError, reconcile
from .tolerance import HeadlineChangeError, compare, describe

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
    headline_diff: list[dict] = field(default_factory=list)  # accepted or (dry run) found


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


@dataclass
class Prepared:
    raw: dict[str, bytes]   # run files (path relative to data/<run_id>/)
    run_manifest: bytes     # data/<run_id>/manifest.json: public fields + file list
    manifest: bytes         # data/manifest.json and data/<run_id>/public-manifest.json


def prepare(snap: Snapshot, run_id: str, now: datetime) -> Prepared:
    """Build, validate and reconcile, or raise."""
    payloads = build_run_files(snap)
    raw: dict[str, bytes] = {}
    for path, payload in payloads.items():
        validate(schema_for(path), payload)
        raw[path] = dumps(payload)
    errors = reconcile(raw, snap.totals)
    if errors:
        raise ReconciliationError(errors)
    public = {
        "schema_version": SCHEMA_VERSION,
        "run_id": run_id,
        "generated_at": now.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data_as_of": build_data_as_of(snap.freshness),
    }
    full = {**public,
            "files": [{"path": p, "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest(),
                       "rows": row_count(payloads[p])} for p, b in raw.items()]}
    validate("manifest", public)
    validate("run_manifest", full)
    return Prepared(raw, dumps(full), dumps(public))


def check_headline(dest: Dest, current: dict | None, new_headline: bytes) -> list[dict]:
    """Compare with the headline of the run the live manifest points to. [] = within tolerance.
    No manifest at all (empty destination): passes with a warning. A manifest whose headline
    can't be read is a violation (fail closed), like a move outside tolerance."""
    if current is None:
        log.warning("export: %s has no manifest; nothing to compare the headline with", dest.url)
        return []
    run = current.get("run_id")
    try:
        published = dest.get_run_file(run, "headline.json") if run else None
    except Exception as e:  # noqa: BLE001 - any read failure fails closed
        published, why = None, f"{type(e).__name__}: {e}"
    else:
        why = "not found" if run else "the manifest has no run_id"
    if published is None:
        return [{"scope": "baseline", "metric": "headline.json", "published": run, "new": None,
                 "delta": None, "limit": None, "error": why[:300]}]
    return compare(published, new_headline)


def stats(raw: dict[str, bytes], manifest: bytes, res: Result) -> None:
    allf = {**raw, "manifest.json": manifest}  # files the run publishes (+ its own manifest)
    sizes = {p: (len(b), len(gzip.compress(b, 6))) for p, b in allf.items()}
    res.files = len(allf)
    res.bytes = sum(s[0] for s in sizes.values())
    res.gzip_bytes = sum(s[1] for s in sizes.values())
    big = max(sizes, key=lambda p: sizes[p][0])
    res.largest = (big, *sizes[big])
    res.over_target = sorted(p for p, s in sizes.items() if s[1] > GZIP_TARGET)


def run_export(read_conn, dest: Dest, *, log_conn=None, force: bool = False, keep: int = 3,
               accept_headline_change: bool = False, dry_run: bool = False,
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
        prep = prepare(snap, run_id, now)
        res = Result("success", run_id=run_id)
        stats(prep.raw, prep.run_manifest, res)
        params.update(files=res.files, bytes=res.bytes, gzip_bytes=res.gzip_bytes,
                      largest=list(res.largest))
        for p in res.over_target:
            log.warning("export: %s is over the %d KB gzipped target", p, GZIP_TARGET // 1024)

        diff = check_headline(dest, current, prep.raw["headline.json"])
        if diff:
            params["headline_diff"] = diff
            res.headline_diff = diff
            msg = (f"headline outside tolerance vs published run {current.get('run_id')}: "
                   f"{describe(diff)}")
            if not accept_headline_change:
                raise HeadlineChangeError(
                    msg + " (review, then re-run with --accept-headline-change)", diff)
            params["headline_change_accepted"] = True
            log.warning("export: %s; accepted (--accept-headline-change)", msg)
        if dry_run:
            log.info("export (dry run): %d files, %d bytes, checks passed; nothing written",
                     res.files, res.bytes)
            return res

        # The run carries its full manifest (file list + checksums; not listed in `files`) and a
        # copy of the slim public one, so a rollback is one copy:
        # data/<old run>/public-manifest.json -> data/manifest.json.
        dest.put_run(run_id, {**prep.raw, "manifest.json": prep.run_manifest,
                              PUBLIC_MANIFEST: prep.manifest})
        dest.put_manifest(prep.manifest)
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
        if isinstance(exc, HeadlineChangeError):
            params["headline_diff"] = exc.diff
        runlog.finish("failed", params, f"{type(exc).__name__}: {exc}"[:2000])
        raise
