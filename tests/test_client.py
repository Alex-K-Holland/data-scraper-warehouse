import json

import pytest
import requests

from dw_etl.client import OpenFemaClient, OpenFemaError


class Resp:
    def __init__(self, body=None, status=200, headers=None, raw=None):
        self.status_code, self.headers = status, headers or {}
        self.content = raw if raw is not None else json.dumps(body).encode()
        self.text = self.content.decode()

    def json(self):
        return json.loads(self.content)


class Session:
    def __init__(self, script):
        self.script, self.headers, self.calls = list(script), {}, []

    def get(self, url, params, timeout):
        self.calls.append((url, dict(params)))
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def make(script, **kw):
    sleeps = []
    s = Session(script)
    kw.setdefault("min_interval", 0)
    return OpenFemaClient(session=s, sleep=sleeps.append, rng=lambda: 1.0, **kw), s, sleeps


def body(n, start=0):
    return {"X": [{"id": i} for i in range(start, start + n)]}


def test_pages_until_short_page():
    c, s, _ = make([Resp(body(2)), Resp(body(2, 2)), Resp(body(1, 4))])
    pages = list(c.pages("v1/X", "X", page_size=2, filter="a gt 1"))
    assert [p.skip for p in pages] == [0, 2, 4]
    assert [call[1]["$skip"] for call in s.calls] == [0, 2, 4]
    assert all(call[1]["$orderby"] == "id" and call[1]["$filter"] == "a gt 1" for call in s.calls)


def test_empty_last_page_not_yielded():
    c, s, _ = make([Resp(body(2)), Resp(body(0))])
    assert len(list(c.pages("v1/X", "X", page_size=2))) == 1
    assert len(s.calls) == 2


def test_max_pages_and_resume_offset():
    c, s, _ = make([Resp(body(2))])
    pages = list(c.pages("v1/X", "X", page_size=2, start_skip=40, max_pages=1))
    assert pages[0].skip == 40 and len(s.calls) == 1


@pytest.mark.parametrize("bad", [
    Resp({}, 429), Resp({}, 503), requests.Timeout("t"), requests.ConnectionError("c"),
    Resp(raw=b'{"X": [')])
def test_retries_transient(bad):
    c, s, sleeps = make([bad, Resp(body(1))])
    assert len(list(c.pages("v1/X", "X", page_size=2))) == 1
    assert len(s.calls) == 2 and len(sleeps) == 1


def test_backoff_grows_and_gives_up():
    c, s, sleeps = make([Resp({}, 500)] * 4, max_retries=3)
    with pytest.raises(OpenFemaError, match="giving up"):
        c.get("v1/X", {})
    assert sleeps == [1.0, 2.0, 4.0] and len(s.calls) == 4


def test_retry_after_honoured():
    c, _, sleeps = make([Resp({}, 429, {"Retry-After": "60"}), Resp(body(0))])
    c.get("v1/X", {})
    assert sleeps == [60.0]


def test_404_is_not_retried():
    c, s, _ = make([Resp({}, 404)])
    with pytest.raises(OpenFemaError, match="404"):
        c.get("v1/X", {})
    assert len(s.calls) == 1


def test_rate_limit_spacing():
    c, _, sleeps = make([Resp(body(0)), Resp(body(0))], min_interval=3.0, clock=lambda: 0.0)
    c.get("v1/X", {})
    c.get("v1/X", {})
    assert sleeps == [3.0]


def test_user_agent_set():
    _, s, _ = make([])
    assert "data-scraper-warehouse" in s.headers["User-Agent"]
