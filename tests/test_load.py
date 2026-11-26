import gzip
import json
import logging

import pytest

from dw_etl.load import (
    _complete_snapshot,
    archive_page,
    canonical_json,
    prune_allowed,
    record_hash,
    validate,
)
from dw_etl.models import DATASETS

CLAIMS = DATASETS["claims"]


def h(rec):
    return record_hash(canonical_json(rec))


def test_hash_ignores_key_order_but_not_values():
    assert h({"a": 1, "b": None}) == h({"b": None, "a": 1})
    assert h({"a": 1}) != h({"a": 2})
    assert len(h({})) == 64


def test_nul_stripped_including_nested():
    text = canonical_json({"a": "x\x00y", "b": [{"c": "\x00"}]})
    assert "\\u0000" not in text and json.loads(text) == {"a": "xy", "b": [{"c": ""}]}


def test_validate_counts_rejects_and_dedupes():
    good = {"id": 1, "dateOfLoss": "1978-01-26T00:00:00.000Z", "extra": "kept"}
    rows, rejects = validate(CLAIMS, [good, dict(good), {"id": 2, "dateOfLoss": "nope"}])
    assert rejects == 1 and len(rows) == 1
    assert rows[0][0] == "1" and json.loads(rows[0][2])["extra"] == "kept"


def test_archive_roundtrip(tmp_path):
    archive_page(tmp_path, CLAIMS, 7, 10000, b'{"x":1}')
    f = tmp_path / "claims" / "7" / "page_000010000.json.gz"
    assert gzip.decompress(f.read_bytes()) == b'{"x":1}'
    archive_page(None, CLAIMS, 7, 0, b"")


class FakeConn:
    """Answers the counting queries in _complete_snapshot and records every statement."""

    def __init__(self, *, seen, stale, previous, recorded=True):
        self.answers = {"openfema_seen WHERE run_id": seen, "NOT EXISTS": stale,
                        "snapshot_rows": previous if recorded else None,
                        "first_seen_at <": previous}
        self.sql = []

    def execute(self, sql, params=None):
        self.sql.append(sql)
        hit = next((v for k, v in self.answers.items() if k in sql), None)
        return type("Cur", (), {"fetchone": lambda _: None if hit is None else (hit,)})()


class FakeClient:
    def dataset_info(self, entity, version):
        return {"lastDataSetRefresh": "2026-11-16T19:24:11.425Z", "recordCount": 900}


def complete(conn):
    params = {"rejects": 0}
    _complete_snapshot(conn, FakeClient(), CLAIMS, 10, "2026-11-16T19:24:11.425Z", params)
    return params


def deletes_raw(conn):
    return any(s.startswith("DELETE FROM staging.openfema_raw") for s in conn.sql)


def test_prune_allowed_threshold():
    assert prune_allowed(950, 1000) and prune_allowed(5, 0)
    assert not prune_allowed(949, 1000)


@pytest.mark.parametrize("recorded", [True, False])
def test_shrunken_snapshot_keeps_superseded_rows(caplog, recorded):
    # Ids mostly stable: only 100 rows are stale, but the snapshot shrank from 1000 to 900.
    conn = FakeConn(seen=900, stale=100, previous=1000, recorded=recorded)
    with caplog.at_level(logging.WARNING, logger="dw_etl.load"):
        params = complete(conn)
    assert not deletes_raw(conn)
    assert params["prune_refused"] == {"stale": 100, "seen": 900, "previous": 1000}
    assert "snapshot_rows" not in params and "pruned" not in params
    assert any(r.levelno == logging.WARNING and "NOT pruning" in r.message for r in caplog.records)
    assert any(s.startswith("DELETE FROM staging.openfema_seen") for s in conn.sql)


def test_full_size_snapshot_prunes_and_records_size():
    conn = FakeConn(seen=990, stale=1000, previous=1000)
    params = complete(conn)
    assert deletes_raw(conn)
    assert params["pruned"] == 1000 and params["snapshot_rows"] == 990
