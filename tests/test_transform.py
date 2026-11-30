import pytest

from dw_etl.transform import run_transforms, should_skip


class FakeCursor:
    statusmessage = "SELECT 0"
    rowcount = 0

    def __init__(self, row=None):
        self.row = row

    def fetchone(self):
        return self.row

    def fetchall(self):
        return self.row or []

    def nextset(self):
        return None


class FakeConn:
    """Answers the lock, change-check and run-id queries; records every statement."""

    def __init__(self, last=(17, "success", 0)):
        self.last = last
        self.sql = []

    def execute(self, sql, params=None):
        self.sql.append((sql, params))
        if "pg_try_advisory_lock" in sql:
            return FakeCursor((True,))
        if "WITH last AS" in sql:
            return FakeCursor(self.last)
        if "RETURNING run_id" in sql:
            return FakeCursor((99,))
        if "pg_matviews" in sql:
            return FakeCursor([("mart.mv_a", True), ("mart.mv_b", False)])
        return FakeCursor()

    def commit(self):
        pass

    def rollback(self):
        pass

    def ran_sql_files(self):
        return any("core." in s and "etl_runs" not in s for s, _ in self.sql)

    def statuses(self):
        return [s for s, _ in self.sql if "etl_runs" in s and ("INSERT" in s or "UPDATE" in s)]


@pytest.mark.parametrize("status,changed,skip", [
    ("success", 0, True),
    ("success", 1, False),
    ("failed", 0, False),    # a failed transform may have committed only some files
    ("running", 0, False),   # orphan of a killed process
    (None, 0, False),        # never transformed
])
def test_should_skip(status, changed, skip):
    assert should_skip(status, changed) is skip


def test_skips_and_logs_when_ingestion_loaded_nothing():
    conn = FakeConn(last=(17, "success", 0))
    assert run_transforms(conn) == "skipped"
    assert not conn.ran_sql_files()
    (insert,) = conn.statuses()
    assert "'skipped'" in insert
    params = next(p for s, p in conn.sql if s.startswith("INSERT") and "'skipped'" in s)[0].obj
    assert params == {"reason": "no staging changes", "since_run": 17}


def test_force_runs_anyway():
    conn = FakeConn(last=(17, "success", 0))
    assert run_transforms(conn, force=True) == "success"
    assert conn.ran_sql_files()
    assert not any("WITH last AS" in s for s, _ in conn.sql)
    assert not any("'skipped'" in s for s in conn.statuses())


@pytest.mark.parametrize("last", [(17, "success", 5), (17, "failed", 0), None])
def test_runs_when_staging_changed_or_last_transform_not_successful(last):
    conn = FakeConn(last=last)
    assert run_transforms(conn) == "success"
    assert conn.ran_sql_files()


def refreshes(conn):
    return [s for s, _ in conn.sql if s.startswith("REFRESH")]


@pytest.mark.parametrize("force,last", [(True, (17, "success", 0)), (False, (17, "success", 5))])
def test_refreshes_mart_mvs_last_and_logs_them(force, last):
    conn = FakeConn(last=last)
    assert run_transforms(conn, force=force) == "success"
    assert refreshes(conn) == ["REFRESH MATERIALIZED VIEW CONCURRENTLY mart.mv_a",
                               "REFRESH MATERIALIZED VIEW mart.mv_b"]
    stmts = [s for s, _ in conn.sql]
    last_sql_file = max(i for i, s in enumerate(stmts) if "core." in s and "etl_runs" not in s)
    assert stmts.index(refreshes(conn)[0]) > last_sql_file
    params = next(p for s, p in conn.sql if "status='success'" in s)
    assert set(params[1].obj["mart_refresh_s"]) == {"mart.mv_a", "mart.mv_b"}


def test_skipped_run_does_not_refresh():
    conn = FakeConn(last=(17, "success", 0))
    assert run_transforms(conn) == "skipped"
    assert refreshes(conn) == []
