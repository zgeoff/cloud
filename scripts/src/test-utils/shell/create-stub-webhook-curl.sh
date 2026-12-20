# shellcheck shell=bash
# create_stub_webhook_curl <bin>: writes <bin>/curl, a stand-in for curl as alert-prod-apply.sh
# posts to a Discord webhook, `curl -fsS --config <file> -H 'Content-Type: application/json' --data @-`
# with the file holding `url = "<https url>"`, so no case reaches Discord and the URL stays out of
# curl's arguments. It logs each call's argv as a JSON line to STUB_TREE/calls, with the config
# file's path replaced by <config>, writes the config's URL to STUB_TREE/webhook-url, and appends
# the body it reads from stdin, as it reads it, to STUB_TREE/webhook-body. By default the webhook takes the post as Discord does, with 204 and no
# body: nothing printed, exit 0. With STUB_WEBHOOK_STATUS=<code> (400 or above) it fails as
# curl -fsS does for an HTTP error answer: "curl: (22) The requested URL returned error: <code>"
# on stderr, exit 22. Any other call ends with exit 97 and "unexpected: <argv>" on stderr.
#
# Not checked against Discord or a real curl (no test reaches the internet). Checked on
# 2026-10-14 against https://discord.com/developers/docs/resources/webhook#execute-webhook (204
# No Content unless ?wait=true) and https://curl.se/docs/manpage.html, the same for curl 8.5.0
# (CI's ubuntu-24.04 runner image) and 8.22.0: -f fails an answer of 400 or above with exit 22,
# and -S keeps the error line that -s hides. The docs do not quote that line; the text here is
# the one curl 7.76 and later print, and needs a sample from each version.
create_stub_webhook_curl() {
  local bin="$1"
  cat > "$bin/curl" << 'STUB'
#!/usr/bin/env bash
config=""
args=("$@")
if [ "$#" = 7 ] && [ "$2" = --config ]; then
  config="$(cat "$3")"
  args[2]="<config>"
fi
printf '%s\0' curl "${args[@]}" | jq -cRs 'split("\u0000")[:-1]' >> "$STUB_TREE/calls"
if [ "$#" = 7 ] && [ "$1 $2 $4 $5 $6 $7" = "-fsS --config -H Content-Type: application/json --data @-" ] &&
  [[ "$config" =~ ^url\ =\ \"https://[^\"]*\"$ ]]; then
  config="${config#url = \"}"
  echo "${config%\"}" >> "$STUB_TREE/webhook-url"
  cat >> "$STUB_TREE/webhook-body"
  if [ -n "${STUB_WEBHOOK_STATUS:-}" ]; then
    echo "curl: (22) The requested URL returned error: $STUB_WEBHOOK_STATUS" >&2
    exit 22
  fi
  exit 0
fi
echo "unexpected: ${args[*]}" >&2
exit 97
STUB
  chmod +x "$bin/curl"
}
