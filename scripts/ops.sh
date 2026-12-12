#!/usr/bin/env bash
# The operator verbs: one stable name for each action that an agent session takes on cloud, so a
# change to a script, a workflow or an address changes this file and not the callers. Each verb
# runs the script or command it wraps unchanged, with that script's own checks, and passes its
# exit code through. See docs/runbooks/prod-apply.md#find-an-operator-command for the procedures.
# Run a verb through its root package script:
#
#   bun run ops:switch-host [-- --build-only | --allow-k3s-restart | --stop-ordinary-page-imps]
#   bun run ops:main-run [-- [--tests '<job names>'] <branch>]
#   bun run ops:preview [-- <pulumi preview flag>…]
#   bun run ops:up [-- <pulumi up flag>…]
#   bun run ops:switch-agent-image -- <image> [<atc config file>]
#   bun run ops:host -- '<remote command>'
#   bun run ops:cancel-prod-lock [-- <pulumi cancel flag>…]
#   bun run ops:store-nixie-verify-kubeconfig
#
# --dry-run, as the first argument after the verb, prints the command and any check the verb runs
# before it, then exits 0 without running either. `up` and `cancel-prod-lock` first refuse, with
# exit 1, while a Main run of a push is queued or in progress, since either would fight that run for
# the prod stack. A usage error exits 2.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
slug=zgeoff/cloud
host="${GEOFFCLOUD_HOST:-root@geoffcloud}"
verbs=(switch-host main-run preview up switch-agent-image host cancel-prod-lock store-nixie-verify-kubeconfig)

usage() {
  echo "usage: ops.sh <verb> [--dry-run] [<argument>…], where <verb> is one of: ${verbs[*]}" >&2
  exit 2
}

# require_no_main_push_run: exits 1 naming each Main run of a push that has not completed, because
# the run's release job holds the prod stack while it applies. It asks GitHub for each status a run
# holds before it completes, rather than reading the newest runs. The main run group keeps one
# waiting push run, so the list is short.
require_no_main_push_run() {
  local status runs found active=
  for status in in_progress queued waiting pending requested; do
    runs="$(gh run list -R "$slug" --workflow main.yml --event push --status "$status" -L 100 --json status,url)"
    found="$(jq -r '.[] | "\(.status) \(.url)"' <<< "$runs")"
    active+="${found:+$found$'\n'}"
  done
  active="${active%$'\n'}"
  if [ -n "$active" ]; then
    echo "ops: a Main run of a push has not completed; wait for it, then run the verb again:" >&2
    echo "  ${active//$'\n'/$'\n'  }" >&2
    exit 1
  fi
}

verb="${1:-}"
[ "$#" -gt 0 ] && shift
dry_run=false
if [ "${1:-}" = --dry-run ]; then
  dry_run=true
  shift
fi

guard=
dir="$repo"
case "$verb" in
  switch-host)
    command=(bash "$repo/scripts/switch-geoffcloud.sh" "$@")
    ;;
  main-run)
    tests=()
    if [ "${1:-}" = --tests ]; then
      if [ -z "${2:-}" ]; then
        echo "usage: ops.sh main-run [--tests '<job names>'] [<branch>]" >&2
        exit 2
      fi
      tests=(-f "tests=$2")
      shift 2
    fi
    if [ "$#" -gt 1 ] || [ "${1-main}" = "" ]; then
      echo "usage: ops.sh main-run [--tests '<job names>'] [<branch>]" >&2
      exit 2
    fi
    command=(gh workflow run main.yml -R "$slug" --ref "${1:-main}" "${tests[@]}")
    ;;
  preview)
    command=(bun run preview -- "$@")
    ;;
  up)
    guard=require_no_main_push_run
    command=(bun run up -- "$@")
    ;;
  switch-agent-image)
    command=(bun "$repo/scripts/switch-agent-image.ts" "$@")
    ;;
  host)
    if [ "$#" -ne 1 ] || [ -z "$1" ]; then
      echo "usage: ops.sh host '<remote command>'" >&2
      exit 2
    fi
    command=(ssh -o BatchMode=yes "$host" "$1")
    ;;
  cancel-prod-lock)
    guard=require_no_main_push_run
    dir="$repo/infra"
    command=(op run --env-file=../.env -- pulumi cancel --stack prod "$@")
    ;;
  store-nixie-verify-kubeconfig)
    if [ "$#" -ne 0 ]; then
      echo "usage: ops.sh store-nixie-verify-kubeconfig" >&2
      exit 2
    fi
    command=(bun "$repo/scripts/write-nixie-verify-kubeconfig.ts")
    ;;
  *) usage ;;
esac

if [ "$dry_run" = true ]; then
  if [ -n "$guard" ]; then
    echo "check: no Main run of a push of $slug is queued or in progress"
  fi
  printf 'run in %s:' "$dir"
  printf ' %q' "${command[@]}"
  printf '\n'
  exit 0
fi

if [ -n "$guard" ]; then "$guard"; fi
cd "$dir"
exec "${command[@]}"
