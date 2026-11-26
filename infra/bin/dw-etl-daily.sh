#!/bin/sh
# Daily incremental of both datasets, then transform. A dataset whose run is already in
# progress is skipped by the ETL itself (advisory lock). One failure does not block the rest.
# Runs through the dw-etl wrapper (infra/bin/dw-etl), the same entry point as manual runs.
ETL=/usr/local/bin/dw-etl
rc=0
$ETL run --dataset declarations --incremental || rc=1
$ETL run --dataset claims --incremental || rc=1
$ETL transform || rc=1
exit $rc
