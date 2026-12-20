# shellcheck shell=bash
# Posts to Discord that the activation of a host switch failed. systemd starts it through the
# OnFailure= of the transient unit switch-geoffcloud, which scripts/switch-geoffcloud.sh starts
# with host/activate-system.sh, so the alert reaches the owner when the runner that started the
# switch is gone. The unit fails when the lock is held, when the host records another commit than
# the switch expected, and when the profile, the record or switch-to-configuration fails.
#
# The webhook is the ALERT_WEBHOOK_URL line of the drift check's credentials file, which systemd
# loads as the credential "alert". The post names the last commit that the host recorded in
# $STATE_DIR/switches, which is the commit of the activation that failed when it got as far as the
# record, and the journal to read. It never prints the webhook. The post is the JSON body
# {"content": …}, sent with curl -f, so a webhook that refuses it fails the unit with curl's status.
# An empty webhook fails (exit 1) before curl runs.
url=$(sed -n 's/^ALERT_WEBHOOK_URL=//p' "$CREDENTIALS_DIRECTORY/alert")
if [ -z "$url" ]; then
  echo "switch-alert: the credentials file holds no ALERT_WEBHOOK_URL" >&2
  exit 1
fi

last=""
if [ -f "$STATE_DIR/switches" ]; then
  last=$(tail -n 1 "$STATE_DIR/switches" | cut -d' ' -f1)
fi
jq -n --arg content "The host switch's activation failed on $HOST_NAME (last commit recorded: ${last:-none}). Read journalctl -u switch-geoffcloud -b, then follow docs/runbooks/host-switches.md#recover-a-failed-switch." \
  '{content: $content}' |
  curl -fsS --config <(printf 'url = "%s"\n' "$url") -H 'Content-Type: application/json' --data @- > /dev/null
