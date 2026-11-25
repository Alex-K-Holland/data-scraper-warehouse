"""Generic OpenFEMA client: polite, retrying, $top/$skip paginator."""
from __future__ import annotations

import logging
import random
import time
from collections.abc import Iterator
from dataclasses import dataclass

import requests

log = logging.getLogger(__name__)

BASE_URL = "https://www.fema.gov/api/open"
USER_AGENT = "data-scraper-warehouse/0.1 (OpenFEMA ETL; python-requests)"
PAGE_SIZE = 10_000  # documented API maximum
RETRYABLE_STATUS = {429, 500, 502, 503, 504}


class OpenFemaError(RuntimeError):
    pass


@dataclass
class Page:
    skip: int
    records: list[dict]
    raw: bytes


class OpenFemaClient:
    def __init__(self, *, min_interval: float = 1.0, max_retries: int = 8, timeout: float = 180,
                 session: requests.Session | None = None, sleep=time.sleep, clock=time.monotonic,
                 rng=random.random):
        self.min_interval = min_interval
        self.max_retries = max_retries
        self.timeout = timeout
        self.session = session or requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self._sleep, self._clock, self._rng = sleep, clock, rng
        self._last_request: float | None = None

    def _throttle(self) -> None:
        if self._last_request is not None:
            wait = self.min_interval - (self._clock() - self._last_request)
            if wait > 0:
                self._sleep(wait)
        self._last_request = self._clock()

    def _backoff(self, attempt: int, retry_after: str | None) -> float:
        delay = min(120.0, 2.0 ** attempt) * (0.5 + self._rng() / 2)
        if retry_after and retry_after.isdigit():
            delay = max(delay, min(float(retry_after), 600.0))
        return delay

    def get(self, path: str, params: dict) -> tuple[dict, bytes]:
        """GET JSON; returns (decoded, raw bytes). Truncated bodies are retried too."""
        url = f"{BASE_URL}/{path}"
        for attempt in range(self.max_retries + 1):
            self._throttle()
            retry_after = None
            try:
                resp = self.session.get(url, params=params, timeout=self.timeout)
                if resp.status_code in RETRYABLE_STATUS:
                    retry_after = resp.headers.get("Retry-After")
                    problem = f"HTTP {resp.status_code}"
                elif resp.status_code != 200:
                    raise OpenFemaError(f"HTTP {resp.status_code} for {path}: {resp.text[:300]}")
                else:
                    raw = resp.content
                    return resp.json(), raw
            except (requests.Timeout, requests.ConnectionError,
                    requests.exceptions.ChunkedEncodingError,
                    requests.exceptions.ContentDecodingError, ValueError) as exc:
                problem = f"{type(exc).__name__}: {exc}"
            if attempt == self.max_retries:
                raise OpenFemaError(f"giving up on {path} after {attempt + 1} attempts: {problem}")
            delay = self._backoff(attempt, retry_after)
            log.warning("%s (%s) attempt %d, retrying in %.1fs", path, problem, attempt + 1, delay)
            self._sleep(delay)
        raise AssertionError("unreachable")

    def pages(self, path: str, entity: str, *, filter: str | None = None, start_skip: int = 0,
              page_size: int = PAGE_SIZE, max_pages: int | None = None) -> Iterator[Page]:
        """Yield pages until a short one. $count is not used: unfiltered it returns a
        catalog figure that does not match the rows actually served."""
        skip, n = start_skip, 0
        while max_pages is None or n < max_pages:
            params = {"$top": page_size, "$skip": skip, "$orderby": "id"}
            if filter:
                params["$filter"] = filter
            data, raw = self.get(path, params)
            if entity not in data:
                raise OpenFemaError(f"{path}: response has no '{entity}' key")
            records = data[entity]
            if records:
                yield Page(skip, records, raw)
            n += 1
            skip += len(records)
            if len(records) < page_size:
                return

    def dataset_info(self, entity: str, version: int) -> dict:
        data, _ = self.get("v1/OpenFemaDataSets", {
            "$filter": f"name eq '{entity}' and version eq {version}",
            "$select": "name,version,lastDataSetRefresh,recordCount"})
        rows = data.get("OpenFemaDataSets") or []
        if len(rows) != 1:
            raise OpenFemaError(f"expected 1 catalog row for {entity} v{version}, got {len(rows)}")
        return rows[0]
