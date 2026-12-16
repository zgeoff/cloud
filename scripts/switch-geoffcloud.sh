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
# since the host's move the imp pin or the disk layout (check-switch-sources.sh), when the new system
# changes how the host boots or who can reach it (host/read-system-manifest.sh), or when the host's
# switch alert would not fire.
#
# Before the build and before the activation it warns, and switches anyway, when the atc daemon
# pin's major differs from the running atc gateway's (check-atc-gateway-skew.sh), when nixie does not
# accept the commit's impd major (check-nixie-impd-major.sh), when the atc pin does not accept a
# secret kind impd stores (check-atc-secret-kinds.sh), and when the activation would stop or restart
# k3s (check-k3s-restart.sh). With --stop-ordinary-page-imps it stops each imp on 4 KiB pages before
# the activation reserves the hugetlb pool (stop-ordinary-page-imps.sh).
#
# Every switch runs the health checks before and after the activation: nixie's /health/ready
# (check-nixie-ready.sh), impd's artifacts (check-impd-artifacts.sh) and the hugetlb pool
# (check-hugetlb-pool.sh). When the activation or the checks after it fail, and the checks passed
# before, it rolls the host back to the system it ran, under the same lock, runs the checks again,
# and fails with "rolled back to <commit>, which passes the checks" or "rolled back to <commit>,
# which still fails the checks". When the checks failed before the switch too, it rolls nothing
# back, because the switch may be the fix, and fails with "no rollback, the checks failed before
# the switch too". It appends that line to $GITHUB_STEP_SUMMARY when that is set.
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
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/nix-image.sh"

mode=switch
stop_ordinary_page_imps=
unattended=
revision=
recorded_commit=
tag_value=
host="${GEOFFCLOUD_HOST:-root@geoffcloud}"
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
    echo "deployed/host names ${recorded_commit:0:7}, which main at ${head:0:7} does not hold, so a newer switch may have moved it; pull main and switch again" >&2
    exit 1
  fi
}

# Sets tag_value, the value of origin's deployed/host tag ref, and recorded_commit, the commit it
# names, both empty when origin has no such tag. The operator's switch reads them before its build:
# the host's lock then refuses the activation when the host records another commit than the tag,
# so a slow build never replaces the system of a newer switch, and the tag push is a lease on
# tag_value. ls-remote prints a "^{}" line with the commit after an annotated tag's own line.
read_deployed_host() {
  local refs
  refs="$(git -C "$repo" ls-remote origin refs/tags/deployed/host 'refs/tags/deployed/host^{}')"
  tag_value="$(awk '$2 == "refs/tags/deployed/host" { print $1 }' <<< "$refs")"
  recorded_commit="$(awk '$2 == "refs/tags/deployed/host^{}" { print $1 }' <<< "$refs")"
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
    hold "deployed/host at $recorded_commit is not an ancestor of $revision, so the switch cannot say what the host runs"
  fi
  verified_commit="$revision"
}

# warn_on_failure <command…>: runs one of the checks before the activation, with its stdout
# passed through. When the check fails, it prints what the check said on stderr as
# "warning: <what it said>; switching anyway" and returns 0, so the switch goes on; a check that
# said nothing is named with its exit code. It drops the carriage return that ssh ends its own
# errors with. A passing check's stderr passes through as it is.
warn_on_failure() {
  local said status=0
  "$@" 2> "$snapshot.said" || status=$?
  said="$(tr -d '\r' < "$snapshot.said")"
  rm -f "$snapshot.said"
  if [ "$status" = 0 ]; then
    if [ -n "$said" ]; then printf '%s\n' "$said" >&2; fi
    return 0
  fi
  printf 'warning: %s; switching anyway\n' "${said:-$* exited $status}" >&2
}

# hold <why>: ends an unattended switch that must not go on. It prints why on stderr, with the
# profile untouched, and exits with the held status, which the job tells from a failure.
hold() {
  printf 'held: %s\n' "$1" >&2
  exit "$held_status"
}

# hold_on_failure <command…>: the unattended counterpart of warn_on_failure. A check that fails
# holds the switch with what the check said, or its exit code when it said nothing, so a check that
# cannot read what it compares holds as well.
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

# The running atc gateway dials the host's atc daemon, so an atc daemon pin of another atc major
# than the gateway's breaks it (scripts/check-atc-gateway-skew.sh). It reads the gateway's pods,
# not its Deployment's spec: a rollout changes the spec first, and the old pod runs until it ends.
# It runs before the build and again before the activation, so a gateway rollout during the build
# or the copy shows too. warn_on_failure runs it, which turns errexit off inside it, so each step
# returns its own failure.
check_gateway_major() {
  local images
  images="$(ssh -o BatchMode=yes "$host" \
    "k3s kubectl -n atc get pods -l app=atc-gateway -o 'jsonpath={.items[*].spec.containers[0].image}'")" ||
    return
  # kubectl's jsonpath joins the pods' images with spaces, and an image reference holds none
  # shellcheck disable=SC2086
  bash "$(dirname "${BASH_SOURCE[0]}")/check-atc-gateway-skew.sh" "$snapshot/nixos/packages/atc.nix" $images
}

# nixie refuses an impd of a major it does not accept (scripts/check-nixie-impd-major.sh). It reads
# the pods and runs at the same two points as the gateway check, and returns each failure the same
# way.
check_nixie_impd_major() {
  local images
  images="$(ssh -o BatchMode=yes "$host" \
    "k3s kubectl -n nixie get pods -l app=nixie -o 'jsonpath={.items[*].spec.containers[?(@.name==\"nixie\")].image}'")" ||
    return
  # kubectl's jsonpath joins the pods' images with spaces, and an image reference holds none
  # shellcheck disable=SC2086
  bash "$(dirname "${BASH_SOURCE[0]}")/check-nixie-impd-major.sh" \
    "$snapshot/nixos/hosts/geoffcloud/configuration.nix" $images
}

# read_dry_activate: asks the copied system which units its activation would stop or restart, and
# prints the plan on stdout. It runs switch-to-configuration dry-activate as nixos-rebuild
# dry-activate does (nix.py: switch_to_configuration), which changes nothing on the host and
# prints its lists on stderr. An ssh or dry-activate failure prints its output on stderr and
# returns its exit code, so a caller names it rather than reads it as no restart.
read_dry_activate() {
  local plan status=0
  plan="$(ssh -o BatchMode=yes "$host" "NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E LOCALE_ARCHIVE \
    -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --pipe --quiet \
    --service-type=exec --unit=switch-geoffcloud-dry-activate '$built/bin/switch-to-configuration' \
    dry-activate" 2>&1)" || status=$?
  if [ "$status" != 0 ]; then
    printf '%s\n' "$plan" >&2
    return "$status"
  fi
  printf '%s\n' "$plan"
}

# A k3s restart can keep nixie down for minutes, so the operator's switch warns when the plan's
# stop or restart lists hold k3s.service (scripts/check-k3s-restart.sh).
check_k3s_restart() {
  local plan
  plan="$(read_dry_activate)" || return
  bash "$(dirname "${BASH_SOURCE[0]}")/check-k3s-restart.sh" <<< "$plan"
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

# A failed unattended activation alerts from the host through the unit that
# nixos/modules/switch-alert.nix adds. A host that runs a system from before that module has no such
# unit, so the switch holds until the owner switches once by hand and the running system has it.
# systemd skips a loaded unit whose ConditionPathExists file is missing, so the switch also holds
# until the credentials file that condition names exists and root can read it. The query reads the
# path from the unit, never the file's content.
# shellcheck disable=SC2016 # $credentials is the remote shell's variable
alert_query='systemctl show -p LoadState --value switch-geoffcloud-alert.service; credentials="$(systemctl cat switch-geoffcloud-alert.service 2> /dev/null | sed -n "s/^ConditionPathExists=//p" | tail -n 1)"; if [ -n "$credentials" ] && [ -f "$credentials" ] && [ -r "$credentials" ]; then echo "readable $credentials"; else echo "unreadable ${credentials:-none}"; fi'
check_switch_alert() {
  local said state credentials
  said="$(ssh -o BatchMode=yes "$host" "$alert_query")" || return
  said="${said//$'\r'/}"
  state="$(sed -n 1p <<< "$said")"
  credentials="$(sed -n 2p <<< "$said")"
  if [ "$state" != loaded ]; then
    echo "the host has no switch-geoffcloud-alert unit loaded (LoadState ${state:-empty}), so a failed activation would not alert; switch by hand once to install it (docs/runbooks/prod-apply.md#set-up-the-host-switch-identity)" >&2
    return 1
  fi
  if [[ "$credentials" != "readable "* ]]; then
    echo "the host's switch-geoffcloud-alert unit has no readable credentials file at ${credentials#unreadable }, so systemd would skip the alert of a failed activation; install the drift check's credentials with scripts/install-drift-check-credentials.sh (docs/runbooks/prod-apply.md#set-up-the-host-switch-identity)" >&2
    return 1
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

# --build-only reaches no host, so it runs none of the checks
if [[ "$mode" == switch ]]; then
  # what the owner prepares by hand before a switch (imp's pin, the disk layout), read from git
  if [ -n "$unattended" ]; then
    hold_on_failure bash "$(dirname "${BASH_SOURCE[0]}")/check-switch-sources.sh" "$recorded_commit" "$commit"
    hold_on_failure check_switch_alert
  fi
  warn_on_failure check_gateway_major
  warn_on_failure check_nixie_impd_major
  # both pins come from the snapshot, which the copy cannot change, so this check runs once
  warn_on_failure bash "$(dirname "${BASH_SOURCE[0]}")/check-atc-secret-kinds.sh" \
    "$snapshot/nixos/hosts/geoffcloud/configuration.nix" "$snapshot/nixos/packages/atc.nix"
fi
echo "== build ${commit:0:7}"

# a failed build exits non-zero here, and set -e stops the script before the switch
built="$(docker run --rm --network host -v geoffcloud-nix-store:/nix -v "$snapshot":/src:ro -w /src \
  "$NIX_IMAGE" nix --extra-experimental-features "nix-command flakes" build --no-link \
  --print-out-paths path:.?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel)"

if [[ ! "$built" =~ ^/nix/store/[a-z0-9]{32}-nixos-system-geoffcloud-[A-Za-z0-9._-]+$ ]]; then
  echo "the build printed no system path: $built" >&2
  exit 1
fi
echo "built $built"

if [[ "$mode" == --build-only ]]; then
  exit 0
fi

echo "== copy to $host"
# the image's own ssh, which nix copy runs: nothing is fetched at run time, so the copy runs only
# what the pinned image holds. The image holds OpenSSH (10.3p1 in the pinned Nix 2.35.2, checked
# 2026-12-16 with `ssh -V` in the container).
docker run --rm --network host -v geoffcloud-nix-store:/nix \
  -v ~/.ssh/known_hosts:/root/.ssh/known_hosts:ro -e NIX_SSHOPTS="-o BatchMode=yes" \
  "$NIX_IMAGE" nix --extra-experimental-features nix-command copy --to "ssh://$host" "$built"

if [ -n "$unattended" ]; then
  hold_on_failure check_system_manifests
fi
warn_on_failure check_k3s_restart

# activate <system> <commit> <expected commit>: as nixos-rebuild 26.11 (nix.py: set_profile,
# switch_to_configuration), the profile first, so a boot after a failed activation still picks the
# system, then its switch-to-configuration, all under the host's switch lock
# (host/activate-system.sh), which records the commit for the host's build lag check. The script
# travels on ssh's stdin and runs as the transient unit switch-geoffcloud, whose output goes to the
# host's journal, never to the ssh session, so a lost connection leaves it to finish. systemd-run
# --wait returns the unit's status, and the session prints the unit's journal lines on stderr.
# OnFailure runs the host's alert, which reaches the owner when the runner is gone.
activate() {
  local args
  # store paths, commits and the one flag, none of which holds a quote; printf quotes them anyway
  args="$(printf '%q ' "$@")"
  ssh -o BatchMode=yes "$host" "script=\"\$(cat)\"; since=\"\$(date +%s)\"; NIXOS_INSTALL_BOOTLOADER=0 \
systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect \
--no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud \
-p OnFailure=switch-geoffcloud-alert.service bash -c \"\$script\" activate-system $args; status=\$?; journalctl --sync; journalctl -q -o cat --since \"@\$since\" \
_SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit \"\$status\"" \
    < "$(dirname "${BASH_SOURCE[0]}")/host/activate-system.sh"
}

# run_health_checks: what a working host passes; each check says on stderr what failed
run_health_checks() {
  local status=0
  bash "$(dirname "${BASH_SOURCE[0]}")/check-nixie-ready.sh" "$host" || status=1
  bash "$(dirname "${BASH_SOURCE[0]}")/check-impd-artifacts.sh" "$host" || status=1
  bash "$(dirname "${BASH_SOURCE[0]}")/check-hugetlb-pool.sh" "$host" || status=1
  return "$status"
}

# report_outcome <line>: the switch's last word on a failure, on stderr and in the job's summary
report_outcome() {
  printf '%s\n' "$1" >&2
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"; fi
}

# fail_switch <why>: a failed activation, or a failure after it. When the checks passed before the
# switch, it rolls the host back under the lock to the system the activation recorded as previous,
# which refuses when another switch ran since, and checks again. It always fails, and never moves
# the tag.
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
  if run_health_checks; then
    report_outcome "$1; rolled back to ${back:-the previous system}, which passes the checks"
  else
    report_outcome "$1; rolled back to ${back:-the previous system}, which still fails the checks"
  fi
  exit 1
}

warn_on_failure check_gateway_major
warn_on_failure check_nixie_impd_major
# before the activation reserves the pool, so a pool that comes up short leaves no guest running
# on ordinary pages beside it
if [ -n "$stop_ordinary_page_imps" ]; then
  bash "$(dirname "${BASH_SOURCE[0]}")/stop-ordinary-page-imps.sh" "$host"
fi
echo "== check $host before the switch"
checks_before=passed
run_health_checks || checks_before=failed
echo "== switch $host"
activate_status=0
activate "$built" "$commit" "$recorded_commit" || activate_status=$?
# the host's lock refused, or another switch held it (host/activate-system.sh): nothing changed
if [ "$activate_status" = 70 ] || [ "$activate_status" = 75 ]; then
  if [ "$activate_status" = 70 ] && [ -z "$unattended" ]; then
    echo "the host records another commit for its running system than deployed/host; when the host runs the tag's commit, record it, or move the tag to the commit the host records, then switch again (docs/runbooks/host-switches.md)" >&2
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
git -C "$repo" push -q --force-with-lease="refs/tags/deployed/host:$tag_value" origin \
  "$commit:refs/tags/deployed/host" || push_status=$?
if [[ "$push_status" != 0 ]]; then
  echo "$host runs ${commit:0:7}, but deployed/host did not move from ${tag_value:-no tag}; check that no" \
    "newer switch moved it, then move it with \`git push --force origin $commit:refs/tags/deployed/host\`" >&2
  exit "$push_status"
fi
echo "== deployed/host moved to $commit"
