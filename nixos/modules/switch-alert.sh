# shellcheck shell=bash
# Records that the activation of a host switch failed, as the node-exporter textfile metric
# host_switch_last_failure_timestamp_seconds in $TEXTFILE_DIR/host_switch_failure.prom, which the
# Grafana rule HostSwitchFailed reads beside the success that host/activate-system.sh records.
# systemd starts it through the OnFailure= of the transient unit switch-geoffcloud, which
# scripts/switch-geoffcloud.sh starts, so the record lands when the runner that started the switch
# is gone. The metric carries the start and commit of the failed unit's own attempt: the line of
# $STATE_DIR/attempts that the activation wrote under the switch lock for the invocation that
# systemd names in MONITOR_INVOCATION_ID. So a failure and a later success order by their attempts,
# even when a retry starts before this runs. With no attempt recorded for the invocation, as when a
# switch failed before the lock, it records now.
#
# The record is written in $STAGING_DIR, which only root can write, and moved into $TEXTFILE_DIR in
# one rename. mv never falls back to a copy, so a staging folder on another mount fails the record.
#
# Inputs, set by the module: TEXTFILE_DIR, STATE_DIR and STAGING_DIR; MONITOR_INVOCATION_ID, set
# by systemd.
set -euo pipefail

started=""
commit=""
invocation="${MONITOR_INVOCATION_ID:-}"
if [ -n "$invocation" ] && [ -f "$STATE_DIR/attempts" ]; then
  read -r started commit < <(awk -v id="$invocation" '$1 == id { line = $2 " " $3 } END { print line }' "$STATE_DIR/attempts") || true
fi

tmp=$(mktemp -p "$STAGING_DIR" .host_switch_failure.XXXXXX)
printf '%s\n' \
  '# HELP host_switch_last_failure_timestamp_seconds When the last host switch activation that failed started.' \
  '# TYPE host_switch_last_failure_timestamp_seconds gauge' \
  "host_switch_last_failure_timestamp_seconds{commit=\"${commit:-none}\"} ${started:-$(date +%s.%6N)}" > "$tmp"
chmod 0644 "$tmp"
if ! mv --no-copy -T "$tmp" "$TEXTFILE_DIR/host_switch_failure.prom"; then
  rm -f "$tmp"
  echo "switch-alert: recording the failure in $TEXTFILE_DIR failed" >&2
  exit 1
fi
