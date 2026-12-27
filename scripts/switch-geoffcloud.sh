#!/usr/bin/env bash
# Build geoffcloud's NixOS system from a clean checkout of main, then switch the host to it.
# Run it from the repo:
#
#   bash scripts/switch-geoffcloud.sh               # build, then switch
#   bash scripts/switch-geoffcloud.sh --build-only  # build and print the system path
#   bash scripts/switch-geoffcloud.sh --stop-ordinary-page-imps  # the hugetlb pool's window
#   bash scripts/switch-geoffcloud.sh --unattended <revision> <deployed/host commit>  # the Main run's
#
# The first three are the operator's switch, from a clean checkout of main. --unattended is the
# switch-host job's, on a checkout of the commit the Main run tested. It holds only what no agent can
# undo: it prints "held: <why>" on stderr and exits 3, with the profile untouched, when the commits
# since the host's change the disk layout (check-switch-sources.sh), when the new system changes how
# the host boots or who can reach it (host/read-system-manifest.sh), or when the switch moves the imp
# pin on a host that already fails the health checks.
#
# With --stop-ordinary-page-imps it stops each imp on 4 KiB pages before the activation reserves the
# hugetlb pool (stop-ordinary-page-imps.sh).
#
# When the commits since deployed/host move the imp pin (check-imp-pin.sh), the switch copies impd's
# database first (copy-impd-db.sh), because an older impd refuses a database that a newer one has
# migrated, and the rollback puts this copy back. It also copies when it cannot read the pins. A
# failed copy stops the switch before it stops an imp or activates anything. IMP_SKIP_DB_COPY=1
# switches with no copy, such as when impd is down and the switch is its fix.
#
# Every switch runs the health checks before and after the activation: nixie's /health/ready
# (check-nixie-ready.sh), impd's artifacts (check-impd-artifacts.sh), the hugetlb pool
# (check-hugetlb-pool.sh) and the start of a throwaway imp (check-imp-start.sh). When the activation
# or the checks after it fail, and the checks passed before, it rolls the host back to the system it
# ran, under the same lock, runs the checks again, and fails with "rolled back to <commit>, which passes the checks" or "rolled back to <commit>,
# which still fails the checks". When the checks failed before the switch too, it rolls nothing
# back, because the switch may be the fix, and fails with "no rollback, the checks failed before
# the switch too". It appends that line to $GITHUB_STEP_SUMMARY when that is set. An unattended
# switch that moves the imp pin holds instead when the checks fail before it, because nothing would
# undo the newer impd's migration.
#
# Every switch activates under a host-side lock (host/activate-system.sh), as a transient unit that
# survives a dropped ssh session, and refuses when the host records another commit for its running
# system than deployed/host held when the switch started. The operator's switch reads the tag before
# its build, refuses when the tag names a commit main does not hold, and moves the tag with a lease
# once the checks pass. The unattended switch never moves the tag: the job does.
#
# The build reads a `git archive` snapshot of the checked commit, from path:.?dir=nixos so that the
# host config can read packages/topology, and the switch activates that build's exact store path,
# with no second evaluation of the flake. A failed build stops the script before anything reaches
# the host.
#
# With SWITCH_TARGET=geoffcloud-home every mode switches the home server instead, with what
# switch-target.sh gives for it: its system, its deployed/home tag and its host inputs, and
# GEOFFCLOUD_HOME_HOST for another destination. Its health checks have no nixie check and add the
# atc daemon's unit, and after each activation it also reserves the rest of a short hugetlb pool
# (top-up-hugetlb-pool.sh). On both hosts it waits for impd after each activation, before the
# checks (wait-for-impd.sh).
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/nix-image.sh"
# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

mode=switch
stop_ordinary_page_imps=
unattended=
revision=
recorded_commit=
tag_value=
usage="usage: switch-geoffcloud.sh [--build-only | --stop-ordinary-page-imps | --unattended <revision> <deployed/host commit>]"

case "${1:-switch}" in
  switch) ;;
  --build-only) mode=--build-only ;;
  --stop-ordinary-page-imps) stop_ordinary_page_imps=1 ;;
  --unattended)
    if [ "$#" != 3 ] || [ -z "$2" ] || [ -z "$3" ]; then
      echo "$usage" >&2
      exit 2
    fi
    unattended=1
    revision="$2"
    recorded_commit="$3"
    ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac

# --build-only reaches no host, so it must not need the jq that reads the address
if [ "$mode" != --build-only ]; then
  host="${switch_host_override:-root@$(bash "$(dirname "${BASH_SOURCE[0]}")/print-geoffcloud-address.sh" "$switch_node")}"
fi

# the status of a held unattended switch, which the job tells from a failed one
held_status=3

repo="$(git rev-parse --show-toplevel)"
snapshot="$(mktemp -d)"

# the archive and a check's captured stderr sit beside the snapshot, so neither reaches the build
teardown() {
  rm -rf "$snapshot" "$snapshot.tar" "$snapshot.said" "$snapshot.running" "$snapshot.new" "$snapshot.diff"
}
trap teardown EXIT

# Sets verified_commit, the exact commit it checked; the build archives that value and never
# reads HEAD again. Each git result is a checked assignment, so a failing git stops the script (set -e)
# rather than reading as clean. Untracked files are allowed: the build reads only the
# commit's `git archive`, so nothing outside the commit can reach it.
require_clean_main() {
  local branch changes head upstream
  branch="$(git -C "$repo" rev-parse --abbrev-ref HEAD)"
  if [[ "$branch" != main ]]; then
    echo "switch from main, not $branch" >&2
    exit 1
  fi
  changes="$(git -C "$repo" status --porcelain --untracked-files=no)"
  if [[ -n "$changes" ]]; then
    echo "the checkout has uncommitted changes" >&2
    exit 1
  fi
  git -C "$repo" fetch -q origin main
  head="$(git -C "$repo" rev-parse HEAD)"
  upstream="$(git -C "$repo" rev-parse origin/main)"
  if [[ "$head" != "$upstream" ]]; then
    echo "main is not origin/main; pull first" >&2
    exit 1
  fi
  verified_commit="$head"
  read_deployed_host
  # A switch-host run can move the tag to a newer commit between the fetch and the tag read; the
  # lease would then let this switch move the tag back. A commit this clone lacks is no ancestor.
  if [[ "$mode" == switch ]] && [ -n "$recorded_commit" ] && ! git -C "$repo" merge-base --is-ancestor "$recorded_commit" "$head" 2> /dev/null; then
    echo "$switch_tag names ${recorded_commit:0:7}, which main at ${head:0:7} does not hold, so a newer switch may have moved it; pull main and switch again" >&2
    exit 1
  fi
}

# Sets tag_value, the value of origin's deployed tag ref (deployed/host or deployed/home), and recorded_commit, the commit it
# names, both empty when origin has no such tag. The operator's switch reads them before its build:
# the host's lock then refuses the activation when the host records another commit than the tag,
# so a slow build never replaces the system of a newer switch, and the tag push is a lease on
# tag_value. ls-remote prints a "^{}" line with the commit after an annotated tag's own line.
read_deployed_host() {
  local refs
  refs="$(git -C "$repo" ls-remote origin "refs/tags/$switch_tag" "refs/tags/$switch_tag^{}")"
  tag_value="$(awk -v ref="refs/tags/$switch_tag" '$2 == ref { print $1 }' <<< "$refs")"
  recorded_commit="$(awk -v ref="refs/tags/$switch_tag^{}" '$2 == ref { print $1 }' <<< "$refs")"
  recorded_commit="${recorded_commit:-$tag_value}"
}

# Sets verified_commit for the unattended switch: the commit the Main run tested, which must be on
# origin/main and a descendant of the commit that deployed/host held when the job started, so that
# the switch only moves the host forward. A commit off main is a failure (exit 1). A tag that is no
# ancestor of the commit holds, because the owner must say what the host runs.
require_unattended_revision() {
  git -C "$repo" cat-file -e "$revision^{commit}"
  if ! git -C "$repo" merge-base --is-ancestor "$revision" origin/main; then
    echo "$revision is not on main" >&2
    exit 1
  fi
  if ! git -C "$repo" merge-base --is-ancestor "$recorded_commit" "$revision"; then
    hold "$switch_tag at $recorded_commit is not an ancestor of $revision, so the switch cannot say what the host runs"
  fi
  verified_commit="$revision"
}

# hold <why>: ends an unattended switch that must not go on. It prints why on stderr, with the
# profile untouched, and exits with the held status, which the job tells from a failure.
hold() {
  printf 'held: %s\n' "$1" >&2
  exit "$held_status"
}

# hold_on_failure <command…>: runs one of the unattended switch's checks. A check that fails holds
# the switch with what the check said, or its exit code when it said nothing, so a check that cannot
# read what it compares holds as well. It drops the carriage return that ssh ends its own errors
# with. A passing check's stderr passes through as it is.
hold_on_failure() {
  local said status=0
  "$@" 2> "$snapshot.said" || status=$?
  said="$(tr -d '\r' < "$snapshot.said")"
  rm -f "$snapshot.said"
  if [ "$status" = 0 ]; then
    if [ -n "$said" ]; then printf '%s\n' "$said" >&2; fi
    return 0
  fi
  # a check of this repo that holds says "held: …" itself
  if [[ "$said" == "held: "* ]]; then
    printf '%s\n' "$said" >&2
    exit "$held_status"
  fi
  hold "${said:-$* exited $status}"
}

# The unattended switch holds when the new system changes how the host boots or who can reach it,
# since no agent can reach a host that lost either. host/read-system-manifest.sh runs on the host as
# root, arrives on ssh's stdin, and fails on any read it cannot make, which holds too.
check_system_manifests() {
  local script changes
  script="$(dirname "${BASH_SOURCE[0]}")/host/read-system-manifest.sh"
  ssh -o BatchMode=yes "$host" "bash -s -- /run/current-system" < "$script" > "$snapshot.running" || return
  ssh -o BatchMode=yes "$host" "bash -s -- '$built'" < "$script" > "$snapshot.new" || return
  local status=0
  diff "$snapshot.running" "$snapshot.new" > "$snapshot.diff" || status=$?
  # diff exits 1 when the files differ, and 2 when it could not compare them
  if [ "$status" -gt 1 ]; then
    echo "diff could not compare the manifests (exit $status)" >&2
    return 1
  fi
  changes="$(awk '/^[<>] / { key = $2; if (key == "file" || key == "unit") key = key " " $3; print key }' \
    "$snapshot.diff" | sort -u | paste -sd , -)" || return
  if [ -n "$changes" ]; then
    echo "the new system changes what decides boot or access ($changes); switch by hand" >&2
    return 1
  fi
}

# the folder of the copy that this switch took of impd's database, which the activation records for
# a rollback to put back
impd_copy=

# copy_impd_db: a copy of impd's database when this switch moves imp. With no deployed tag, there is
# no commit to compare pins with, so it takes no copy: no switch has run on geoffcloud then, and on
# the home server it is the operator's set-up switch (docs/runbooks/home-server.md).
copy_impd_db() {
  local pin said
  [ -n "$recorded_commit" ] || return 0
  pin="$(bash "$(dirname "${BASH_SOURCE[0]}")/check-imp-pin.sh" "$recorded_commit" "$commit")" || pin=unknown
  [ "$pin" != same ] || return 0
  # before the copy, because each later push tries again and nothing prunes the copies
  if [ -n "$unattended" ] && [ "$checks_before" != passed ]; then
    hold "the switch moves imp, and the checks failed before it, so a failed switch would not roll back; the next push tries again"
  fi
  if [ "${IMP_SKIP_DB_COPY:-}" = 1 ]; then
    echo "== made no copy of impd's database (IMP_SKIP_DB_COPY=1)"
    return
  fi
  echo "== copy impd's database on $host"
  if said="$(IMPD_DB_HOST="$host" bash "$(dirname "${BASH_SOURCE[0]}")/copy-impd-db.sh" "pre-${commit:0:7}")"; then
    printf '%s\n' "$said"
    # copy-impd-db-host's last line is "copy: <folder> (<size and mode>)"
    impd_copy="$(sed -nE 's|^copy: (/root/imp-db-backups/[A-Za-z0-9._-]+)( .*)?$|\1|p' <<< "$said" | tail -n 1)"
  else
    if [ -n "$said" ]; then printf '%s\n' "$said"; fi
  fi
  if [ -z "$impd_copy" ]; then
    echo "impd's database could not be copied, so nothing was switched; fix the cause and switch again, or switch with no copy: IMP_SKIP_DB_COPY=1" >&2
    exit 1
  fi
}

verified_commit=""
if [ -n "$unattended" ]; then
  require_unattended_revision
else
  require_clean_main
fi
commit="$verified_commit"
git -C "$repo" archive -o "$snapshot.tar" "$commit"
tar -x -f "$snapshot.tar" -C "$snapshot"
rm -f "$snapshot.tar"

# a change to the disk layout, which the owner approves before a switch, read from git
if [ -n "$unattended" ]; then
  hold_on_failure bash "$(dirname "${BASH_SOURCE[0]}")/check-switch-sources.sh" "$recorded_commit" "$commit"
fi
echo "== build ${commit:0:7}"

# tries a pull that Docker Hub fails again, where the build's docker run would fail with it
bash "$(dirname "${BASH_SOURCE[0]}")/pull-nix-image.sh" -i "$NIX_IMAGE"

# a failed build exits non-zero here, and set -e stops the script before the switch
built="$(docker run --rm --network host -v "$switch_nix_store":/nix -v "$snapshot":/src:ro -w /src \
  "$NIX_IMAGE" nix --extra-experimental-features "nix-command flakes" build --no-link \
  --print-out-paths "path:.?dir=nixos#nixosConfigurations.$switch_target.config.system.build.toplevel")"

if [[ ! "$built" =~ ^/nix/store/[a-z0-9]{32}-nixos-system-$switch_target-[A-Za-z0-9._-]+$ ]]; then
  echo "the build printed no system path: $built" >&2
  exit 1
fi
echo "built $built"

if [[ "$mode" == --build-only ]]; then
  exit 0
fi

echo "== copy to $host"
# The copy's ssh runs in the container, whose DNS skips the runner's split DNS and asks the cloud's
# resolver, which need not know a tailnet name. The runner's own resolver, glibc through
# systemd-resolved, sends a tailnet name to the tailnet's DNS, as for the access check and every
# other ssh call of this script. So the runner resolves the host, and the container gets the address
# in its hosts file, which the image's ssh reads. getent answers an IPv4 address in $host with that
# address, and asks no resolver for it.
destination="${host#ssh://}"
host_name="${destination##*@}"
host_name="${host_name%%:*}"
looked=0
host_address="$(timeout 30 getent ahostsv4 "$host_name")" || looked=$?
host_address="$(awk 'NR == 1 { print $1 }' <<< "$host_address")"
# timeout exits 124 when the command outlives it
if [ "$looked" = 124 ]; then
  echo "the runner's IPv4 lookup of $host_name timed out after 30 s, so nothing was copied or switched" >&2
  exit 1
fi
if [ "$looked" != 0 ] || [ -z "$host_address" ]; then
  echo "the runner's resolver has no IPv4 address for $host_name (getent exit $looked), so nothing was copied or switched" >&2
  exit 1
fi
# the image's own ssh, which nix copy runs: nothing is fetched at run time, so the copy runs only
# what the pinned image holds. The image holds OpenSSH (10.3p1 in the pinned Nix 2.35.2, checked
# 2026-12-16 with `ssh -V` in the container). That ssh reads the runner's known_hosts as its global
# known-hosts file. Nix takes one ssh:// before the destination.
docker run --rm --network host --add-host "$host_name:$host_address" -v "$switch_nix_store":/nix \
  -v ~/.ssh/known_hosts:/etc/ssh/ssh_known_hosts:ro -e NIX_SSHOPTS="-o BatchMode=yes" \
  "$NIX_IMAGE" nix --extra-experimental-features nix-command copy --to "ssh://$destination" "$built"

if [ -n "$unattended" ]; then
  hold_on_failure check_system_manifests
fi

# activate <system> <commit> <expected commit> [<copy of impd's database>]: as nixos-rebuild 26.11 (nix.py: set_profile,
# switch_to_configuration), the profile first, so a boot after a failed activation still picks the
# system, then its switch-to-configuration, all under the host's switch lock
# (host/activate-system.sh), which records the commit for the host's build lag check. The script
# travels on ssh's stdin and runs as the transient unit switch-geoffcloud, whose output goes to the
# host's journal, never to the ssh session, so a lost connection leaves it to finish. systemd-run
# --wait returns the unit's status, and the session prints the unit's journal lines on stderr.
# OnFailure runs the host's alert, which reaches the owner when the runner is gone. The home server
# has none. systemd-run passes the unit only the variables it names, so the home server's impd
# dataset, which the rollback's restore reads, is set and named there.
activate() {
  local args environment="" passed="" on_failure=""
  if [ -n "$switch_impd_dataset" ]; then
    environment="IMPD_DATASET=$switch_impd_dataset "
    passed="-E IMPD_DATASET "
  fi
  if [ -n "$switch_alert_unit" ]; then
    on_failure="-p OnFailure=$switch_alert_unit "
  fi
  # store paths, commits and the one flag, none of which holds a quote; printf quotes them anyway
  args="$(printf '%q ' "$@")"
  ssh -o BatchMode=yes "$host" "script=\"\$(cat)\"; since=\"\$(date +%s)\"; ${environment}NIXOS_INSTALL_BOOTLOADER=0 \
systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK ${passed}--collect \
--no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud \
${on_failure}bash -c \"\$script\" activate-system $args; status=\$?; journalctl --sync; journalctl -q -o cat --since \"@\$since\" \
_SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit \"\$status\"" \
    < "$(dirname "${BASH_SOURCE[0]}")/host/activate-system.sh"
}

# The switch precedes the release. Read the applied phase, not the candidate's.
run_health_checks() {
  local check attempt status=0 phase=
  if [[ "$switch_target" == geoffcloud ]]; then
    for attempt in 1 2 3; do
      if phase="$(timeout 20 ssh -o BatchMode=yes "$host" "k3s kubectl -n nixie get pvc nixie-data --ignore-not-found -o 'jsonpath={.metadata.annotations.kubernetes\.io/change-cause}'")"; then
        break
      fi
      phase=unknown
      if [[ "$attempt" != 3 ]]; then sleep 1; fi
    done
  fi
  for check in "${switch_checks[@]}"; do
    if [[ "$phase" == nixie.phase=v2 && ("$check" == check-nixie-ready || "$check" == check-imp-start) ]]; then
      bash "$(dirname "${BASH_SOURCE[0]}")/$check.sh" "$host" --v2 || status=1
    elif [[ "$phase" == unknown && "$check" == check-nixie-ready ]]; then
      echo 'cannot read the applied nixie phase' >&2
      status=1
    elif [[ "$phase" == nixie.phase=stopped && "$check" == check-nixie-ready ]]; then
      timeout 90 ssh -o BatchMode=yes "$host" 'bash -s -- k3s' \
        < "$(dirname "${BASH_SOURCE[0]}")/check-nixie-stopped.sh" || status=1
    elif [[ ("$phase" == nixie.phase=stopped || "$phase" == unknown) && "$check" == check-imp-start ]]; then
      bash "$(dirname "${BASH_SOURCE[0]}")/$check.sh" "$host" --agent || status=1
    else
      bash "$(dirname "${BASH_SOURCE[0]}")/$check.sh" "$host" || status=1
    fi
  done
  return "$status"
}

# settle_host: what a host needs between an activation and its checks. A step that fails only says
# so, because the checks decide whether the switch passed.
settle_host() {
  local step
  for step in "${switch_settle[@]}"; do
    bash "$(dirname "${BASH_SOURCE[0]}")/$step.sh" "$host" || true
  done
}

# report_outcome <line>: the switch's last word on a failure, on stderr and in the job's summary
report_outcome() {
  printf '%s\n' "$1" >&2
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"; fi
}

# fail_switch <why>: a failed activation, or a failure after it. When the checks passed before the
# switch, it rolls the host back under the lock to the system the activation recorded as previous,
# which refuses when another switch ran since, and checks again. The rollback puts back impd's
# database when this switch copied it. It always fails, and never moves the tag.
fail_switch() {
  local back="${recorded_commit:0:7}" status=0
  if [ "$checks_before" != passed ]; then
    report_outcome "$1; no rollback, the checks failed before the switch too"
    exit 1
  fi
  echo "== roll back $host from ${commit:0:7}" >&2
  activate --roll-back "$built" "$commit" || status=$?
  if [ "$status" != 0 ]; then
    report_outcome "$1; the rollback to ${back:-the previous system} failed with exit $status"
    exit 1
  fi
  settle_host
  if run_health_checks; then
    report_outcome "$1; rolled back to ${back:-the previous system}, which passes the checks"
  else
    report_outcome "$1; rolled back to ${back:-the previous system}, which still fails the checks"
  fi
  exit 1
}

# the activation writes the boot files even where it installs no bootloader, and into the folder
# under a partition that is not mounted, so the host would boot its old system with nothing said
for mount in "${switch_mounts[@]}"; do
  if ! ssh -o BatchMode=yes "$host" mountpoint -q "$mount"; then
    report_outcome "$mount is not mounted on $host, or could not be checked, so nothing switched; mount it, then switch again ($switch_runbook)"
    exit 1
  fi
done

echo "== check $host before the switch"
checks_before=passed
run_health_checks || checks_before=failed
copy_impd_db
# before the activation reserves the pool, so a pool that comes up short leaves no guest running
# on ordinary pages beside it
if [ -n "$stop_ordinary_page_imps" ]; then
  bash "$(dirname "${BASH_SOURCE[0]}")/stop-ordinary-page-imps.sh" "$host"
fi
echo "== switch $host"
activate_status=0
activate "$built" "$commit" "$recorded_commit" ${impd_copy:+"$impd_copy"} || activate_status=$?
# the host's lock refused, or another switch held it (host/activate-system.sh): nothing changed
if [ "$activate_status" = 70 ] || [ "$activate_status" = 75 ]; then
  if [ "$activate_status" = 70 ] && [ -z "$unattended" ]; then
    echo "the host records another commit for its running system than $switch_tag; when the host runs the tag's commit, record it, or move the tag to the commit the host records, then switch again ($switch_runbook)" >&2
  fi
  exit "$activate_status"
fi
if [ "$activate_status" != 0 ]; then
  fail_switch "the activation of ${commit:0:7} failed with exit $activate_status"
fi

current=""
current="$(ssh -o BatchMode=yes "$host" readlink /run/current-system)" ||
  fail_switch "the host's running system could not be read after the switch to ${commit:0:7}"
if [[ "$current" != "$built" ]]; then
  fail_switch "the host runs $current, not the built $built"
fi
echo "== $host runs $current"
# the failed units only inform; a lost connection here shows in the checks below
ssh -o BatchMode=yes "$host" systemctl --failed --no-legend --plain || true
settle_host
if ! run_health_checks; then
  fail_switch "the checks after the switch to ${commit:0:7} failed"
fi

if [ -n "$unattended" ]; then
  # the job moves the tag, with the deploy tag app's token and a lease on the value it read
  echo "== $host runs ${commit:0:7}"
  exit 0
fi

# The tag records the commit the host runs, and this activation decides that, so the push moves the
# tag even when it names a later commit. The push is a lease on the value the switch read before its
# build, like the switch-host job's (move-deployed-host.sh): when a switch-host run moved the tag
# since, the push fails rather than undo it. A failed push fails the switch with git's exit code and
# the command that moves the tag by hand, because the host runs the commit.
push_status=0
git -C "$repo" push -q --force-with-lease="refs/tags/$switch_tag:$tag_value" origin \
  "$commit:refs/tags/$switch_tag" || push_status=$?
if [[ "$push_status" != 0 ]]; then
  echo "$host runs ${commit:0:7}, but $switch_tag did not move from ${tag_value:-no tag}; check that no" \
    "newer switch moved it, then move it with \`git push --force origin $commit:refs/tags/$switch_tag\`" >&2
  exit "$push_status"
fi
echo "== $switch_tag moved to $commit"
