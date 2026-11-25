#!/bin/sh
# Daily incremental of both datasets, then transform. A dataset whose run is already in
# progress is skipped by the ETL itself (advisory lock). One failure does not block the rest.
PY=/opt/etl/.venv/bin/python
rc=0
$PY -m dw_etl run --dataset declarations --incremental || rc=1
$PY -m dw_etl run --dataset claims --incremental || rc=1
$PY -m dw_etl transform || rc=1
exit $rc
