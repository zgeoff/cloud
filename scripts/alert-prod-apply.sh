#!/usr/bin/env bash
# Posts the `release` job alert to Discord: "The prod apply is held for a manual apply: <run>"
# when the run ended held (OUTCOME held), "The prod apply passed, but a check of nixie after it
# failed: <run>" when the check job failed (CHECK_RESULT failure), else "The prod apply failed:
# <run>". The webhook URL is a secret. With an <env file>, it reads ALERT_WEBHOOK_URL's op://
# reference from the file, resolves it with `op read`, and prints only the ::add-mask:: line that
# hides it in the rest of the log. With no argument, it takes the URL from DISCORD_WEBHOOK_URL, a
# GitHub secret that the log already masks, prints nothing, and runs no op, so a job that only
# alerts needs no 1Password token. The post is the JSON body {"content": …}, sent with curl -f, so a
# webhook that refuses it fails the run with curl's exit status.
#
# With ALERT_KIND=host-switch it posts the switch-host job's alert instead: "The host switch is held
# for a manual switch: <run>" when OUTCOME is held, else "The host switch failed: <run>". With
# SWITCH_TARGET=geoffcloud-home too, each names "The home server's switch" instead.
#
# It reads OUTCOME (the apply job's outcome, empty when that job never reached it), CHECK_RESULT
# (the check job's result, which runs only after an apply job that applied and passed) and RUN_URL
# (the run's page), and op reads its token from OP_SERVICE_ACCOUNT_TOKEN. An env file with no
# ALERT_WEBHOOK_URL, an empty token, and an empty DISCORD_WEBHOOK_URL with no env file each fail
# (exit 1) before anything posts. An empty or extra argument is a usage error (exit 2).
#
#   OUTCOME=<outcome> CHECK_RESULT=<result> RUN_URL=<url> bash scripts/alert-prod-apply.sh <env file>
#   DISCORD_WEBHOOK_URL=<webhook> OUTCOME=<outcome> RUN_URL=<url> bash scripts/alert-prod-apply.sh
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [ "$#" -gt 1 ] || { [ "$#" = 1 ] && [ -z "$1" ]; }; then
  echo "usage: alert-prod-apply.sh <env file>, or DISCORD_WEBHOOK_URL=<webhook> alert-prod-apply.sh" >&2
  exit 2
fi
: "${RUN_URL:?}"

if [ "${ALERT_KIND:-}" = host-switch ]; then
  subject="The host switch"
  job=switch-host
  if [ "$switch_target" = geoffcloud-home ]; then
    subject="The home server's switch"
    job=switch-home
  fi
  if [ "${OUTCOME:-}" = held ]; then
    what="$subject is held for a manual switch"
  else
    what="$subject failed"
  fi
elif [ "${OUTCOME:-}" = held ]; then
  what="The prod apply is held for a manual apply"
elif [ "${CHECK_RESULT:-}" = failure ]; then
  what="The prod apply passed, but a check of nixie after it failed"
else
  what="The prod apply failed"
fi

if [ "$#" = 0 ]; then
  # an environment secret that was never set reaches the step as an empty string
  if [ -z "${DISCORD_WEBHOOK_URL:-}" ]; then
    echo "alert-prod-apply: DISCORD_WEBHOOK_URL is empty; set the DISCORD_WEBHOOK_URL secret of the job's environment (host-switch for the ${job:-switch-host} job) to the alert webhook" >&2
    exit 1
  fi
  url="$DISCORD_WEBHOOK_URL"
else
  file="$1"
  reference="$(sed -n 's/^ALERT_WEBHOOK_URL=//p' "$file")"
  if [ -z "$reference" ]; then
    echo "alert-prod-apply: $file sets no ALERT_WEBHOOK_URL" >&2
    exit 1
  fi
  # op answers an empty token with only "error initializing client: ", as on the prod environment's
  # first runs, before its secret was set
  if [ -z "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]; then
    echo "alert-prod-apply: OP_SERVICE_ACCOUNT_TOKEN is empty; set the prod environment's secret to the deploy account's token" >&2
    exit 1
  fi
  url="$(op read --no-newline "$reference")"
  echo "::add-mask::$url"
fi
jq -n --arg content "$what: $RUN_URL" '{content: $content}' |
  curl -fsS --config <(printf 'url = "%s"\n' "$url") -H 'Content-Type: application/json' --data @- > /dev/null
