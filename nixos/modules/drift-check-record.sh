# shellcheck shell=bash
# Records the outcome of a drift check run as node-exporter textfile metrics in
# $TEXTFILE_DIR/drift_check.prom, which the Grafana rules HostDriftCheckStale, HostDriftFound and
# HostDriftCheckFailed read. Root runs it in the drift-check unit's ExecStopPost, after every run,
# because the dynamic user can't write the textfile folder. scripts/run-host-drift-check.ts writes
# the outcome, none, drift or failed, to $OUTCOME_RECORD_FILE. A run that wrote none, such as one
# killed before its end, counts as failed.
#
# Inputs, set by the module: TEXTFILE_DIR and OUTCOME_RECORD_FILE.
set -euo pipefail

outcome=""
if [ -f "$OUTCOME_RECORD_FILE" ]; then
  outcome=$(head -n 1 "$OUTCOME_RECORD_FILE")
fi

drift=0
failed=0
case "$outcome" in
  none) ;;
  drift) drift=1 ;;
  *) failed=1 ;;
esac

tmp=$(mktemp -p "$TEXTFILE_DIR" .drift_check.XXXXXX)
printf '%s\n' \
  '# HELP drift_check_last_run_timestamp_seconds When the scheduled drift check last ended.' \
  '# TYPE drift_check_last_run_timestamp_seconds gauge' \
  "drift_check_last_run_timestamp_seconds $(date +%s)" \
  '# HELP drift_check_drift_found Whether the last drift check found drift in prod.' \
  '# TYPE drift_check_drift_found gauge' \
  "drift_check_drift_found $drift" \
  '# HELP drift_check_failed Whether the last drift check failed before it could tell.' \
  '# TYPE drift_check_failed gauge' \
  "drift_check_failed $failed" > "$tmp"
chmod 0644 "$tmp"
mv "$tmp" "$TEXTFILE_DIR/drift_check.prom"
rm -f "$OUTCOME_RECORD_FILE"
