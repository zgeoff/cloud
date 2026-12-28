# shellcheck shell=bash
# Records that the activation of a host switch failed, as the node-exporter textfile metric
# host_switch_last_failure_timestamp_seconds in $TEXTFILE_DIR/host_switch_failure.prom, which the
# Grafana rule HostSwitchFailed reads beside the success that host/activate-system.sh records.
# systemd starts it through the OnFailure= of the transient unit switch-geoffcloud, which
# scripts/switch-geoffcloud.sh starts, so the record lands when the runner that started the switch
# is gone. The metric carries the start and commit that the activation wrote to $STATE_DIR/attempt
# under the switch lock, so a failure and a later success order by their attempts, whenever this
# runs. With no attempt recorded, as when a switch failed before the lock, it records now.
#
# The record is written in $STATE_DIR, which only root can write, and moved into $TEXTFILE_DIR in
# one rename.
#
# Inputs, set by the module: TEXTFILE_DIR and STATE_DIR.
set -euo pipefail

started=""
commit=""
if [ -f "$STATE_DIR/attempt" ]; then
  read -r started commit < "$STATE_DIR/attempt" || true
fi

tmp=$(mktemp -p "$STATE_DIR" .host_switch_failure.XXXXXX)
printf '%s\n' \
  '# HELP host_switch_last_failure_timestamp_seconds When the last host switch activation that failed started.' \
  '# TYPE host_switch_last_failure_timestamp_seconds gauge' \
  "host_switch_last_failure_timestamp_seconds{commit=\"${commit:-none}\"} ${started:-$(date +%s)}" > "$tmp"
chmod 0644 "$tmp"
if ! mv -T "$tmp" "$TEXTFILE_DIR/host_switch_failure.prom"; then
  rm -f "$tmp"
  echo "switch-alert: recording the failure in $TEXTFILE_DIR failed" >&2
  exit 1
fi
