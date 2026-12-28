# shellcheck shell=bash
# Records that the activation of a host switch failed, as the node-exporter textfile metric
# host_switch_last_failure_timestamp_seconds in $TEXTFILE_DIR/host_switch_failure.prom, which the
# Grafana rule HostSwitchFailed reads beside the success that host/activate-system.sh records.
# systemd starts it through the OnFailure= of the transient unit switch-geoffcloud, which
# scripts/switch-geoffcloud.sh starts, so the record lands when the runner that started the switch
# is gone. The metric carries the last commit the host recorded in $STATE_DIR/switches, which is
# the failed activation's commit when it got as far as the record.
#
# Inputs, set by the module: TEXTFILE_DIR and STATE_DIR.
set -euo pipefail

last=""
if [ -f "$STATE_DIR/switches" ]; then
  last=$(tail -n 1 "$STATE_DIR/switches" | cut -d' ' -f1)
fi

tmp=$(mktemp -p "$TEXTFILE_DIR" .host_switch_failure.XXXXXX)
printf '%s\n' \
  '# HELP host_switch_last_failure_timestamp_seconds When a host switch last failed to activate.' \
  '# TYPE host_switch_last_failure_timestamp_seconds gauge' \
  "host_switch_last_failure_timestamp_seconds{commit=\"${last:-none}\"} $(date +%s)" > "$tmp"
chmod 0644 "$tmp"
mv "$tmp" "$TEXTFILE_DIR/host_switch_failure.prom"
