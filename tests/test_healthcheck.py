"""Nightly alerting: infra/bin/dw-etl-daily.sh + infra/bin/hc-ping against a local HTTP server.

The ETL is replaced by a fake `dw-etl` (DW_ETL) whose exit code per step comes from FAKE_RC_<step>.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar

import pytest

ROOT = Path(__file__).resolve().parents[1]
DAILY = ROOT / "infra/bin/dw-etl-daily.sh"
HC_PING = ROOT / "infra/bin/hc-ping"

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="needs bash")

FAKE_ETL = r"""#!/bin/sh
# fake dw-etl: name the step from its arguments, print something, exit FAKE_RC_<step>
case "$*" in
  *declarations*) s=declarations ;; *claims*) s=claims ;;
  transform*) s=transform ;; export*) s=export ;; *) s=other ;;
esac
echo "INFO fake $s: $*"
if [ "$s" = export ] && [ "${FAKE_RC_export:-0}" = 3 ]; then
  echo "ERROR dw_etl.export export: headline outside tolerance vs published run R1: ALL/ALL pct_upper_claims 23.86 -> 25.10 (+1.24 pt; limit ±0.5 pt) (review, then re-run with --accept-headline-change)"
fi
[ "$s" = claims ] && [ -n "$FAKE_SPAM" ] && head -c 30000 /dev/zero | tr '\0' 'x' && echo
eval "exit \${FAKE_RC_$s:-0}"
"""


class Recorder(BaseHTTPRequestHandler):
    hits: ClassVar[list[tuple[str, str, bytes]]] = []
    status = 200

    def _reply(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b""
        type(self).hits.append((self.command, self.path, body))
        self.send_response(type(self).status)
        self.end_headers()
        self.wfile.write(b"OK")

    do_GET = do_POST = _reply

    def log_message(self, *a):
        pass


@pytest.fixture
def server():
    class H(Recorder):
        hits: ClassVar[list] = []
        status = 200
    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield srv, H, f"http://127.0.0.1:{srv.server_port}/ping/abc"
    srv.shutdown()


@pytest.fixture
def fake_etl(tmp_path):
    p = tmp_path / "dw-etl"
    p.write_text(FAKE_ETL)
    p.chmod(0o755)
    return p


def run_daily(fake_etl, tmp_path, url=None, **rcs):
    env = {"PATH": os.environ["PATH"], "DW_ETL": str(fake_etl), "DW_HC_PING": str(HC_PING),
           "TMPDIR": str(tmp_path), "HC_RETRY_DELAY": "0.05"}
    if url is not None:
        env["HC_PING_URL"] = url
    env.update({k if k == "FAKE_SPAM" else f"FAKE_RC_{k}": str(v) for k, v in rcs.items()})
    # hc-ping's shebang is /usr/bin/python3; run it with this interpreter for portability.
    wrapper = tmp_path / "hc-ping"
    wrapper.write_text(f"#!/bin/sh\nexec {sys.executable} {HC_PING} \"$@\"\n")
    wrapper.chmod(0o755)
    env["DW_HC_PING"] = str(wrapper)
    return subprocess.run(["bash", str(DAILY)], check=False, env=env, capture_output=True, text=True,
                          timeout=60)


def paths(h):
    return [(m, p.split("?")[0]) for m, p, _ in h.hits]


def test_success_pings_start_then_success(server, fake_etl, tmp_path):
    _, H, url = server
    r = run_daily(fake_etl, tmp_path, url)
    assert r.returncode == 0, r.stderr
    assert paths(H) == [("GET", "/ping/abc/start"), ("GET", "/ping/abc")]
    rids = {p.split("rid=")[1] for _, p, _ in H.hits}
    assert len(rids) == 1 and len(rids.pop()) == 36           # start and finish share one rid
    assert "INFO fake export: export --nightly" in r.stdout    # output still reaches the journal
    sent = [ln for ln in r.stdout.splitlines() if ln.startswith("hc-ping:")]
    assert sent == ["hc-ping: start sent", "hc-ping: success sent"]  # one line per ping
    assert url not in r.stdout + r.stderr                      # never the URL
    assert not list(tmp_path.glob("dw-etl-daily.*"))           # temp log removed


def test_failure_posts_summary_and_log_tail(server, fake_etl, tmp_path):
    _, H, url = server
    r = run_daily(fake_etl, tmp_path, url, transform=1)
    assert r.returncode == 1
    assert paths(H) == [("GET", "/ping/abc/start"), ("POST", "/ping/abc/fail")]
    body = H.hits[1][2].decode()
    assert "1 step(s) failed" in body and "- transform (exit 1)" in body
    assert "INFO fake declarations" in body and "INFO fake export" in body
    assert "headline outside tolerance" not in body
    assert "hc-ping: start sent" in body                       # the start line is in the log tail
    assert r.stdout.splitlines()[-1] == "hc-ping: fail sent"


def test_export_exit_3_is_a_failure_with_the_diff(server, fake_etl, tmp_path):
    _, H, url = server
    r = run_daily(fake_etl, tmp_path, url, export=3)
    assert r.returncode == 1
    assert paths(H)[-1] == ("POST", "/ping/abc/fail")
    body = H.hits[-1][2].decode()
    head = body.split("--- last")[0]
    assert "export (exit 3: headline outside tolerance" in head
    assert "ALL/ALL pct_upper_claims 23.86 -> 25.10 (+1.24 pt; limit ±0.5 pt)" in head


def test_body_is_capped_to_the_last_10_kb(server, fake_etl, tmp_path):
    _, H, url = server
    r = run_daily(fake_etl, tmp_path, url, claims=1, FAKE_SPAM=1)
    assert r.returncode == 1
    body = H.hits[-1][2]
    assert len(body) < 11 * 1024
    assert b"[...]" in body and b"INFO fake export" in body    # the end of the log is kept


def test_no_url_no_pings_same_exit_code(server, fake_etl, tmp_path):
    _, H, _ = server
    assert run_daily(fake_etl, tmp_path, None).returncode == 0
    r = run_daily(fake_etl, tmp_path, "", claims=2)
    assert r.returncode == 1 and "hc-ping" not in r.stdout + r.stderr
    assert H.hits == []


def test_unreachable_monitor_never_fails_the_job(fake_etl, tmp_path):
    with socket_closed_port() as port:
        t = time.monotonic()
        r = run_daily(fake_etl, tmp_path, f"http://127.0.0.1:{port}/x")
    assert r.returncode == 0
    assert "start ping failed" in r.stdout or "/start ping failed" in r.stdout
    assert "http://127.0.0.1" not in r.stdout + r.stderr       # the URL is never printed
    assert time.monotonic() - t < 30


def test_monitor_errors_do_not_change_the_exit_code(server, fake_etl, tmp_path):
    _, H, url = server
    H.status = 500
    r = run_daily(fake_etl, tmp_path, url)
    assert r.returncode == 0
    assert len(H.hits) == 2 * 4                                # 1 try + 3 retries, per ping
    H.hits.clear()
    H.status = 404                                             # wrong check: no retries
    assert run_daily(fake_etl, tmp_path, url, transform=1).returncode == 1
    assert len(H.hits) == 2


class socket_closed_port:
    def __enter__(self):
        import socket
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        self.port = s.getsockname()[1]
        s.close()
        return self.port

    def __exit__(self, *a):
        return False


# ---------------------------------------------------------------------------- hc-ping unit
def _load_hc():
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("hc_ping", str(HC_PING))
    spec = importlib.util.spec_from_loader("hc_ping", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def test_build_and_bad_args():
    hc = _load_hc()
    assert hc.build(["start"]) == ("/start", None)
    assert hc.build(["success"]) == ("", None)
    assert hc.build(["fail", "--summary", "a"]) == ("/fail", b"a\n")
    with pytest.raises(ValueError):
        hc.build(["bogus"])
    with pytest.raises(ValueError):
        hc.build(["fail", "--log"])
    # bad arguments still exit 0 when a URL is set
    env = {**os.environ, "HC_PING_URL": "http://127.0.0.1:9/x"}
    assert subprocess.run([sys.executable, str(HC_PING), "bogus"], check=False, env=env,
                          capture_output=True).returncode == 0


def test_tail_missing_log(tmp_path):
    hc = _load_hc()
    assert b"log unavailable" in hc.tail(str(tmp_path / "nope"))
