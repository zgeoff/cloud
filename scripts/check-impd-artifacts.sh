#!/usr/bin/env bash
# Check that impd reports no bad artifact. switch-geoffcloud.sh runs it after nixie reports ready,
# so impd answers, and before it moves deployed/host:
#
#   bash scripts/check-impd-artifacts.sh <host>
#
# impd verifies its own artifacts, the images, templates, checkpoints, sleep states and boot
# templates that its imps boot and restore from, and lists the ones with a missing or unreadable
# file in the `artifacts` field of `impz info`: `bad` holds at most 50 of them, oldest
# first, and `badCount` counts them all. The check reads that field over one `podman exec` through
# ssh, so it needs no knowledge of where impd keeps its files. A database restored across a
# preview-image change can name an image whose file a later impd removed, and the preview-image
# unit sees the name at its reference and adds nothing, so every imp boot from it fails.
# It prints one line and exits 0 when badCount is 0. It exits 1 and names each listed artifact
# when badCount is above 0, or when the field is absent because impd predates the check (impd
# 8.21.0 added it); an ssh failure stops it with ssh's exit code.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: check-impd-artifacts.sh <host>" >&2
  exit 2
fi
host="$1"

# The host switch runs this check against the impz of the old release before it and of the new one
# after it. The old impz prints JSON only with --json. The new one refuses the flag, always prints
# JSON, and alone has `create`.
info="$(ssh -o BatchMode=yes "$host" "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'")"
if ! jq -e '.artifacts | type == "object"' <<< "$info" > /dev/null; then
  version="$(jq -r '.version // "unknown"' <<< "$info")"
  echo "impd $version predates the artifact check, which impd 8.21.0 added" >&2
  exit 1
fi
bad_count="$(jq -r '.artifacts.badCount' <<< "$info")"
if [ "$bad_count" = 0 ]; then
  echo "== impd reports no bad artifact"
  exit 0
fi

# one `<kind> <name or id> <part> <problem>` line per bad part; a name is JSON-quoted when it holds a
# control character, such as a newline, so each part stays on one line
jq -r '.artifacts.bad[] | . as $a | .parts[] | "impd'"'"'s \($a.kind) \(($a.name // $a.id) | if explode | any(. < 32) then tojson else . end) has its \(.part) \(.problem)"' <<< "$info" >&2
listed="$(jq -r '.artifacts.bad | length' <<< "$info")"
if [ "$bad_count" -gt "$listed" ]; then
  echo "and $((bad_count - listed)) more bad artifacts that impd does not list" >&2
fi
if jq -e '.artifacts.bad | any(.kind == "image")' <<< "$info" > /dev/null; then
  echo "re-add each image from its reference with \`impz images add <ref> --name <name>\`" \
    "(docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)" >&2
fi
if jq -e '.artifacts.bad | any(.kind == "template")' <<< "$info" > /dev/null; then
  echo "remove each template with \`impz images remove <name>\` and make it again with \`impz templates create <imp> <name>\`" >&2
fi
if jq -e '.artifacts.bad | any(.kind == "checkpoint")' <<< "$info" > /dev/null; then
  echo "delete each checkpoint whose disk is gone with \`impz checkpoints remove <imp> <checkpoint>\`," \
    "after \`impz checkpoints unpin <imp> <checkpoint>\` when it is pinned" >&2
fi
exit 1
