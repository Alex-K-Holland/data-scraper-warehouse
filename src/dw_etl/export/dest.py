"""Where an export goes: a local directory (file:///path) or an S3 prefix (s3://bucket/data).

Layout under the destination root:
    <run_id>/...        immutable run files, incl. manifest.json (full: file list + checksums)
                        and public-manifest.json (copy of the public manifest, for rollback)
    manifest.json       slim public manifest; points to the current run; written last
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Protocol
from urllib.parse import urlparse

log = logging.getLogger(__name__)

RUN_RE = re.compile(r"^[0-9]{8}T[0-9]{6}Z-(e[0-9]+|local)$")
CONTENT_TYPE = "application/json"
CACHE_RUN = "public, max-age=31536000, immutable"
CACHE_MANIFEST = "public, max-age=60"
MANIFEST = "manifest.json"
PUBLIC_MANIFEST = "public-manifest.json"  # in each run: the slim manifest, for rollback


class Dest(Protocol):
    url: str

    def put_run(self, run_id: str, files: dict[str, bytes]) -> None: ...
    def put_manifest(self, body: bytes) -> None: ...
    def get_manifest(self) -> dict | None: ...
    def get_run_file(self, run_id: str, rel: str) -> bytes | None: ...
    def list_runs(self) -> list[str]: ...
    def delete_run(self, run_id: str) -> int: ...


class LocalDest:
    """A directory, e.g. for the Vite dev server (it serves it at /data)."""

    def __init__(self, root: Path):
        self.root = root
        self.url = root.as_uri()

    def put_run(self, run_id: str, files: dict[str, bytes]) -> None:
        for rel, body in files.items():
            p = self.root / run_id / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(body)

    def put_manifest(self, body: bytes) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        tmp = self.root / f".{MANIFEST}.tmp"
        tmp.write_bytes(body)
        os.replace(tmp, self.root / MANIFEST)  # atomic: readers see the old or the new one

    def get_manifest(self) -> dict | None:
        p = self.root / MANIFEST
        return json.loads(p.read_bytes()) if p.exists() else None

    def get_run_file(self, run_id: str, rel: str) -> bytes | None:
        p = self.root / run_id / rel
        return p.read_bytes() if p.is_file() else None

    def list_runs(self) -> list[str]:
        if not self.root.is_dir():
            return []
        return sorted(p.name for p in self.root.iterdir() if p.is_dir() and RUN_RE.match(p.name))

    def delete_run(self, run_id: str) -> int:
        assert RUN_RE.match(run_id), run_id
        d = self.root / run_id
        n = sum(1 for p in d.rglob("*") if p.is_file())
        shutil.rmtree(d)
        return n


class S3Dest:
    """An S3 prefix. Credentials come from the standard chain: AWS_* env vars on CT 220
    (/etc/dw-etl.env), AWS_PROFILE locally. The exporter user cannot GetObject, so the current
    manifest is read through the public URL when given (CloudFront, up to 60 s stale)."""

    def __init__(self, bucket: str, prefix: str, *, client=None, public_manifest_url: str | None = None,
                 workers: int = 16):
        prefix = prefix.strip("/")
        if prefix != "data" and not prefix.startswith("data/"):
            raise ValueError(f"refusing to export outside data/: s3://{bucket}/{prefix}")
        self.bucket, self.prefix = bucket, prefix
        self.url = f"s3://{bucket}/{prefix}"
        self.public_manifest_url = public_manifest_url
        self.workers = workers
        if client is None:
            import boto3
            from botocore.config import Config

            client = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "us-east-2"),
                                  config=Config(max_pool_connections=workers))
        self.s3 = client

    def _key(self, rel: str) -> str:
        return f"{self.prefix}/{rel}"

    def _put(self, key: str, body: bytes, cache: str) -> None:
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=body, ContentType=CONTENT_TYPE,
                           CacheControl=cache)

    def put_run(self, run_id: str, files: dict[str, bytes]) -> None:
        with ThreadPoolExecutor(self.workers) as pool:
            list(pool.map(lambda kv: self._put(self._key(f"{run_id}/{kv[0]}"), kv[1], CACHE_RUN),
                          files.items()))

    def put_manifest(self, body: bytes) -> None:
        self._put(self._key(MANIFEST), body, CACHE_MANIFEST)

    def _get(self, rel: str) -> bytes | None:
        """GetObject, or, when the exporter may not (AccessDenied), the same path under the
        public URL (CloudFront). None if the object does not exist."""
        from botocore.exceptions import ClientError

        try:
            return self.s3.get_object(Bucket=self.bucket, Key=self._key(rel))["Body"].read()
        except ClientError as e:
            code = e.response.get("Error", {}).get("Code")
            if code in ("NoSuchKey", "404"):
                return None
            if code not in ("AccessDenied", "403"):
                raise
        base = self.public_base
        if not base:
            raise PermissionError(f"cannot read {self._key(rel)}: no GetObject and no public URL")
        import requests

        r = requests.get(base + rel, timeout=30)
        if r.status_code == 404:
            return None
        r.raise_for_status()
        return r.content

    @property
    def public_base(self) -> str | None:
        """https://host/data/ from DW_EXPORT_PUBLIC_MANIFEST_URL (…/data/manifest.json)."""
        u = self.public_manifest_url
        if not u:
            return None
        if not u.endswith("/" + MANIFEST):
            raise ValueError(f"public manifest URL must end in /{MANIFEST}: {u}")
        return u[: -len(MANIFEST)]

    def get_manifest(self) -> dict | None:
        """None only when the destination has no manifest; unreadable raises (fail closed)."""
        body = self._get(MANIFEST)
        return None if body is None else json.loads(body)

    def get_run_file(self, run_id: str, rel: str) -> bytes | None:
        assert RUN_RE.match(run_id), run_id
        return self._get(f"{run_id}/{rel}")

    def list_runs(self) -> list[str]:
        runs = []
        for page in self.s3.get_paginator("list_objects_v2").paginate(
                Bucket=self.bucket, Prefix=f"{self.prefix}/", Delimiter="/"):
            for cp in page.get("CommonPrefixes", []):
                name = cp["Prefix"][len(self.prefix) + 1:].rstrip("/")
                if RUN_RE.match(name):
                    runs.append(name)
        return sorted(runs)

    def delete_run(self, run_id: str) -> int:
        assert RUN_RE.match(run_id), run_id
        n = 0
        for page in self.s3.get_paginator("list_objects_v2").paginate(
                Bucket=self.bucket, Prefix=self._key(f"{run_id}/")):
            keys = [{"Key": o["Key"]} for o in page.get("Contents", [])]
            if keys:
                resp = self.s3.delete_objects(Bucket=self.bucket,
                                              Delete={"Objects": keys, "Quiet": True})
                if resp.get("Errors"):
                    raise RuntimeError(f"delete errors under {run_id}: {resp['Errors'][:3]}")
                n += len(keys)
        return n


def parse_dest(url: str, *, public_manifest_url: str | None = None, s3_client=None) -> Dest:
    u = urlparse(url)
    if u.scheme == "file":
        if u.netloc not in ("", "localhost"):
            raise ValueError(f"file URL must be file:///absolute/path: {url}")
        return LocalDest(Path(u.path))
    if u.scheme == "s3":
        if not u.netloc:
            raise ValueError(f"s3 URL needs a bucket: {url}")
        return S3Dest(u.netloc, u.path, client=s3_client, public_manifest_url=public_manifest_url)
    raise ValueError(f"unsupported destination (use s3://bucket/data or file:///path): {url}")


def select_prune(runs: list[str], *, keep: int, protect: set[str]) -> list[str]:
    """Run prefixes to delete: everything but the `keep` newest (run ids sort by their UTC
    timestamp) and anything in `protect` (the run the manifest points to)."""
    if keep < 1:
        raise ValueError("keep must be >= 1")
    valid = sorted((r for r in runs if RUN_RE.match(r)), reverse=True)
    newest = set(valid[:keep])
    return sorted(r for r in valid if r not in newest and r not in protect)
