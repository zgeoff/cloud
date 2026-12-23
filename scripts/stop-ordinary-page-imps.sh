#!/usr/bin/env bash
# Stop every imp whose guest runs or sleeps on 4 KiB pages, so it boots cold on the hugetlb pool at
# its next use. switch-geoffcloud.sh runs it before the activation that reserves the pool when
# --stop-ordinary-page-imps names the pool's switch window:
#
#   bash scripts/stop-ordinary-page-imps.sh <host>          # stop each imp on 4 KiB pages
#   bash scripts/stop-ordinary-page-imps.sh --plan <host>   # print the stop order, stop nothing
#   bash scripts/stop-ordinary-page-imps.sh --check <host>  # fail naming each one, stop nothing
#
# The stop order is the names in IMP_STOP_ORDER, then the other imps' names sorted, then the names
# in IMP_STOP_LAST, each list separated by spaces or commas and kept in its own order. A name in
# both lists goes first, and a name that is on 2 MiB pages or not on the host is skipped. Each mode
# prints the order first.
#
# impd 6.3.2 wakes a snapshot on the pages its guest ran on (pickWakeHugePages in zgeoff/impz
# packages/daemon/src/imps/imps/pick-wake-huge-pages.ts), and gives guests on 4 KiB pages only the
# RAM budget less the pool (buildBudgets in packages/daemon/src/imp-ops/governor/build-budgets.ts).
# When a pool change leaves that share short, impd's enforcement sleeps such guests at a time it
# picks, and a wake that the share refuses boots a fixed-memory imp cold onto the pool. This script
# makes the same move once, in an order the operator picks. It also stops each elastic imp on 4 KiB
# pages, which boots cold onto the pool when impd runs with IMP_ELASTIC_POOL_PAGES=on.
# `impz stop` frees the imp's memory and its snapshot, and keeps its disk; the guest's processes
# and sessions end. impd records the page size as `"hugePages": "2M"` in the imp's vm.json at each
# cold boot and in each snapshot/meta.json it writes, under /var/lib/imp/imps/<id>/ in imp-host
# (buildImpPaths in packages/daemon/src/vm/storage/data-layout.ts, both written with
# JSON.stringify(…, null, 2)). A running or sleeping imp counts as on 2 MiB pages when either file
# says so, because a wake between the listing and the read removes the snapshot's file; with
# neither, it is on 4 KiB pages. An imp in another state has no guest. The script lists the imps
# with `impz list --builders`, since a plain listing leaves out the image builders impd runs
# for builds, and reads the files with one `podman exec`, both over ssh. `impz stop` does not take
# a builder, so a builder on 4 KiB pages fails every mode before any stop: run the script again
# once its build ends. --check exits 1 when it finds an imp on 4 KiB pages, and an ssh failure
# stops every mode with ssh's exit code. impd's names hold only lowercase letters, digits and
# hyphens (NameSchema in packages/api/src/schemas/name-schema.ts), and the script checks each
# before it puts one in a remote command.
set -euo pipefail

mode=stop
case "${1:-}" in
  --plan | --check)
    mode="${1#--}"
    shift
    ;;
esac
if [ "$#" -ne 1 ]; then
  echo "usage: stop-ordinary-page-imps.sh [--plan | --check] <host>" >&2
  exit 2
fi
host="$1"
imps_dir=/var/lib/imp/imps

# The host switch runs this against the impz of the old release, which lists with `ls` and prints
# JSON only with --json. A later impz has `list` alone and always prints JSON. The help of `list`
# tells them apart without impd, so a refusal from impd reaches the operator as it is.
records="$(ssh -o BatchMode=yes "$host" "podman exec imp-host sh -c 'if impz list --help >/dev/null 2>&1; then impz list --builders; else impz ls --json --builders; fi'")"
# one `<id> <name> <state> <kind>` line per imp, its kind `user` or `builder`
imps="$(jq -r '.[] | "\(.id) \(.name) \(.state) \(.kind // "user")"' <<< "$records")"
# one `<id> <snapshot pages> <vm pages>` line per imp folder, each 2M or 4K
sizes="$(ssh -o BatchMode=yes "$host" "podman exec imp-host sh -c 'cd $imps_dir && for d in *; do s=4K; v=4K; grep -qs \"\\\"hugePages\\\": \\\"2M\\\"\" \"\$d/snapshot/meta.json\" && s=2M; grep -qs \"\\\"hugePages\\\": \\\"2M\\\"\" \"\$d/vm.json\" && v=2M; echo \"\$d \$s \$v\"; done'")"

# `<name> <state>` of each imp whose guest is on 4 KiB pages
declare -A states=()
# `<name> <state>` of each image builder whose guest is on 4 KiB pages
builders=()
while read -r id name state kind; do
  [ -n "${id:-}" ] || continue
  case "$state" in
    sleeping | running) ;;
    *) continue ;;
  esac
  # either file, since a wake between the two reads removes the snapshot's
  if awk -v id="$id" '$1 == id && ($2 == "2M" || $3 == "2M") { found = 1 } END { exit !found }' \
    <<< "$sizes"; then
    continue
  fi
  if [[ ! "$name" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "impd's imp '$name' has a name that is not a plain impd name; stop it by hand" >&2
    exit 1
  fi
  if [ "$kind" = builder ]; then
    builders+=("$name $state")
  else
    states["$name"]="$state"
  fi
done <<< "$imps"

if [ "${#builders[@]}" -gt 0 ]; then
  for builder in "${builders[@]}"; do
    echo "image builder ${builder% *}: its ${builder#* } guest is on 4 KiB pages, and impz stop" \
      "does not take a builder" >&2
  done
  echo "wait for each build to end, then run this again" >&2
  exit 1
fi

order=()
last=()
declare -A ordered=()
first_names="${IMP_STOP_ORDER:-}"
for name in ${first_names//,/ }; do
  if [ -n "${states[$name]+set}" ] && [ -z "${ordered[$name]+set}" ]; then
    order+=("$name")
    ordered["$name"]=1
  fi
done
last_names="${IMP_STOP_LAST:-}"
for name in ${last_names//,/ }; do
  if [ -n "${states[$name]+set}" ] && [ -z "${ordered[$name]+set}" ]; then
    last+=("$name")
    ordered["$name"]=1
  fi
done
while read -r name; do
  if [ -n "$name" ] && [ -z "${ordered[$name]+set}" ]; then
    order+=("$name")
    ordered["$name"]=1
  fi
done < <(printf '%s\n' "${!states[@]}" | LC_ALL=C sort)
order+=("${last[@]}")

if [ "${#order[@]}" = 0 ]; then
  echo "== no imp on $host is on 4 KiB pages"
  exit 0
fi
listed="${order[*]}"
echo "== stop order on $host: ${listed// /, }"

for name in "${order[@]}"; do
  case "$mode" in
    check) echo "imp $name: its ${states[$name]} guest is on 4 KiB pages" >&2 ;;
    plan) echo "== would stop $name: its ${states[$name]} guest is on 4 KiB pages" ;;
    stop)
      echo "== stop $name: its ${states[$name]} guest is on 4 KiB pages"
      ssh -o BatchMode=yes "$host" "podman exec imp-host impz stop $name" > /dev/null
      ;;
  esac
done

case "$mode" in
  check)
    echo "stop each with \`bash scripts/stop-ordinary-page-imps.sh <host>\`, so its next" \
      "boot can take the pool" >&2
    exit 1
    ;;
  stop) echo "== stopped ${#order[@]} imps; each keeps its disk and needs a cold boot at its next use" ;;
esac
