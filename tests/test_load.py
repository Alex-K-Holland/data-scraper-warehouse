import gzip
import json

from dw_etl.load import archive_page, canonical_json, record_hash, validate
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
