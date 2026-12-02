#!/bin/bash
# Daily incremental of both datasets, then transform, then the website export. A dataset whose
# run is already in progress is skipped by the ETL itself (advisory lock). One failure does not
# block the rest. `export --nightly` does nothing unless DW_EXPORT_ENABLED=true, and skips when
# the destination already holds the latest successful transform (so it runs only after a
# transform that actually ran, or catches up after a failed export).
# Runs through the dw-etl wrapper (infra/bin/dw-etl), the same entry point as manual runs.
#
# Alerting (optional): with HC_PING_URL set in /etc/dw-etl.env, pings <url>/start first, then
# <url> on success or <url>/fail (failed steps + the last ~10 KB of this run's output) on any
# failure; export exit 3 (headline outside tolerance) is a failure with the diff in the summary.
# A ping failure never fails the job (infra/bin/hc-ping always exits 0). No URL: no pings.
# The output still goes to the journal as before.
ETL=${DW_ETL:-/usr/local/bin/dw-etl}
HC_PING=${DW_HC_PING:-$(dirname "$(readlink -f "$0")")/hc-ping}

LOG=$(mktemp "${TMPDIR:-/tmp}/dw-etl-daily.XXXXXX") || LOG=/dev/null
trap '[ "$LOG" = /dev/null ] || rm -f "$LOG"' EXIT
HC_RID=$(cat /proc/sys/kernel/random/uuid 2>/dev/null || true)
export HC_RID

hc() { [ -n "${HC_PING_URL:-}" ] && "$HC_PING" "$@" 2>&1 | tee -a "$LOG"; return 0; }

rc=0
failed=()
# step NAME CMD...: run, copy output to the journal and the log, remember failures.
step() {
    local name=$1 s
    shift
    "$@" 2>&1 | tee -a "$LOG"
    s=${PIPESTATUS[0]}
    if [ "$s" -ne 0 ]; then
        rc=1
        if [ "$name" = export ] && [ "$s" -eq 3 ]; then
            failed+=("export (exit 3: headline outside tolerance; review params.headline_diff, then dw-etl export --accept-headline-change)")
        else
            failed+=("$name (exit $s)")
        fi
    fi
}

hc start
step declarations $ETL run --dataset declarations --incremental
step claims $ETL run --dataset claims --incremental
step transform $ETL transform
step export $ETL export --nightly

if [ "$rc" -eq 0 ]; then
    hc success
else
    args=(--summary "dw-etl-daily on $(hostname): ${#failed[@]} step(s) failed")
    for f in "${failed[@]}"; do args+=(--summary "- $f"); done
    # The tolerance diff, as the export logged it (one line).
    diff=$(grep -m1 'headline outside tolerance' "$LOG" 2>/dev/null | cut -c1-4000)
    [ -n "$diff" ] && args+=(--summary "" --summary "$diff")
    hc fail "${args[@]}" --log "$LOG"
fi
exit $rc
