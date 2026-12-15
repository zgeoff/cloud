#!/usr/bin/env bash
# Build geoffcloud's NixOS system from a clean checkout of main, then switch the host to it.
# Run it from the repo:
#
#   bash scripts/switch-geoffcloud.sh               # build, then switch
#   bash scripts/switch-geoffcloud.sh --build-only  # build and print the system path
#   bash scripts/switch-geoffcloud.sh --stop-ordinary-page-imps  # the hugetlb pool's window
#   bash scripts/switch-geoffcloud.sh --unattended <revision> <deployed/host commit>  # the Main run's
#
# The first three are the operator's switch, from a clean checkout of main, as the paragraphs below
# say. --unattended is the switch-host job's of the Main workflow, which runs it on a checkout of the
# commit the run tested. It switches only a change that interrupts nothing the owner must see, and
# otherwise holds: it prints "held: <why>" on stderr and exits 3, with the profile untouched. See
# the unattended switch paragraph below.
#
# Before the build, and again before the activation, it compares the commit with what runs in the
# cluster: the atc daemon pin against each running atc gateway pod's atc major, since atc breaks its
# daemon protocol only in a major release (check-atc-gateway-skew.sh), and the commit's impd major
# against the one each running nixie pod accepts (check-nixie-impd-major.sh). Before the build it
# also checks that the commit's atc daemon pin accepts each secret kind its impd stores
# (check-atc-secret-kinds.sh). After the copy it asks the copied system whether its activation
# would stop or restart k3s, which can keep nixie down for minutes (check-k3s-restart.sh). None of
# these stops the switch: each prints a warning on stderr that ends "switching anyway" when it
# finds a mismatch or cannot read what it compares, such as on an ssh, kubectl or gh failure, and
# the switch goes on. Expect downtime until the cluster catches up.
# With --stop-ordinary-page-imps, after those checks and before the activation reserves the hugetlb
# pool, it stops each imp whose guest is on 4 KiB pages (stop-ordinary-page-imps.sh, in the order
# that IMP_STOP_ORDER, the names and IMP_STOP_LAST give), so each boots cold on the pool and none
# runs on ordinary pages beside a pool that comes up short; the imps keep their disks.
# After the activation it waits for nixie's /health/ready to report every part ready
# (check-nixie-ready.sh), and fails with each part that is not, since nixie needs impd to start.
# Then it fails with each artifact that impd reports as bad (check-impd-artifacts.sh), since every
# imp boot or restore from one fails. Last it fails when the host reserved fewer
# hugetlb pages than its system configures (check-hugetlb-pool.sh), since impd refuses each boot
# and wake past them, and a reboot reserves the whole pool.
# Once every check after the activation passes, it moves origin's deployed/host tag to the switched
# commit, so a change that reaches the host only through a switch counts as shipped once the host
# runs it. A failed switch leaves the tag where it was.
# The unattended switch takes the commit to build and the commit the deployed/host tag held when
# the job started. It builds from the same `git archive` snapshot, and it turns every warning above
# into a hold, and holds further when: the commits since the host's commit move the imp pin or touch
# the disk layout (check-switch-sources.sh), the host has no switch alert unit loaded or no
# readable file where that unit's credentials condition points, the root file
# system has less free space than the closure needs or /boot less than its floor, the copied
# system's dry-activate output cannot be read or would stop, restart or reload a unit outside the
# allowlist (check-switch-plan.sh), or the new system differs from the running one in boot, mounts,
# activation script, huge page pool, sshd, Tailscale or nftables (compare-system-manifests.sh). It
# never stops guests, and it never moves the tag: the job does, with the deploy tag app's token.
# Every switch activates under a host-side lock (host/activate-system.sh), and refuses when the host
# records another commit for its running system than the tag held when the switch started. The
# operator's switch reads the tag before its build, refuses when the tag names a commit that main
# does not hold, and moves it with a lease on that value, so a slow switch by hand never undoes a
# newer switch-host run. A failed activation alerts from the host.
# The switch runs only after the build exits 0: a failed build stops the script before anything
# reaches the host. The build reads a `git archive` snapshot of the checked commit, not the working
# tree, so an edit made while the script runs changes nothing. The snapshot's root is the flake's
# source (path:.?dir=nixos), not nixos/ alone, because the host config reads the shared constants
# in packages/topology (nixos/topology.nix). The switch activates that build's exact store path: it
# copies the closure to the host, points the system profile at it and runs its
# switch-to-configuration, as nixos-rebuild does, with no second evaluation of the flake.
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
  rm -rf "$snapshot" "$snapshot.tar" "$snapshot.said" "$snapshot.running" "$snapshot.new"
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
  if [ -n "$recorded_commit" ] && ! git -C "$repo" merge-base --is-ancestor "$recorded_commit" "$head" 2> /dev/null; then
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

# check_compatibility <command…>: runs a check that warns in an operator's switch and holds in an
# unattended one
check_compatibility() {
  if [ -n "$unattended" ]; then
    hold_on_failure "$@"
  else
    warn_on_failure "$@"
  fi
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

# The unattended switch holds on any unit outside the allowlist, k3s among them, and on a plan it
# cannot read (scripts/check-switch-plan.sh), before it sets the profile. The end line goes after
# the plan only here, once dry-activate exited 0, so a plan cut short holds.
check_switch_plan() {
  local plan
  plan="$(read_dry_activate)" || return
  bash "$(dirname "${BASH_SOURCE[0]}")/check-switch-plan.sh" <<< "$plan"$'\n'"dry-activate exited 0"
}

# The unattended switch holds on a new kernel, initrd, kernel parameters, huge page pool, or any
# change to what decides access to the host, even one that restarts no unit
# (scripts/compare-system-manifests.sh). host/read-system-manifest.sh runs on the host as root and
# arrives on ssh's stdin. The new system's manifest is read after the copy, from the copied path.
check_system_manifests() {
  local script
  script="$(dirname "${BASH_SOURCE[0]}")/host/read-system-manifest.sh"
  ssh -o BatchMode=yes "$host" "bash -s -- /run/current-system" < "$script" > "$snapshot.running" || return
  ssh -o BatchMode=yes "$host" "bash -s -- '$built'" < "$script" > "$snapshot.new" || return
  bash "$(dirname "${BASH_SOURCE[0]}")/compare-system-manifests.sh" "$snapshot.running" "$snapshot.new"
}

# The copy adds at most the closure to the host's root file system, and the activation then writes
# the generation's boot files and the journal. The root floor is the closure's size plus 2 GiB for
# those, so a copy never fills the disk that sshd and the journal need. `nix path-info -S` prints the
# path, a tab and the closure's bytes padded with spaces to 11 columns, as the pinned image's nix
# 2.35.2 printed it on 2026-12-16.
# /boot is its own 1 GiB vfat file system (nixos/hosts/geoffcloud/disko.nix), which systemd-boot's
# installer writes during the activation, after the profile moved. The unattended switch holds a new
# kernel or initrd, so its install writes only a loader entry and the systemd-boot binary, each under
# 1 MiB; the 128 MiB floor also leaves room for one kernel and initrd pair, so the owner's next switch
# that brings one never fills /boot halfway through an install. df names /boot's own mount point
# only while /boot is mounted, so a /boot that reads as / holds too.
check_free_space() {
  local closure root_target root_free boot_target boot_free headroom=$((2 * 1024 * 1024 * 1024))
  local boot_floor=$((128 * 1024 * 1024)) usage
  closure="$(docker run --rm --network host -v geoffcloud-nix-store:/nix "$NIX_IMAGE" nix \
    --extra-experimental-features "nix-command flakes" path-info -S "$built" | cut -f2 | tr -d ' ')" || return
  if [[ ! "$closure" =~ ^[0-9]+$ ]]; then
    echo "nix path-info printed no closure size: $closure" >&2
    return 1
  fi
  usage="$(ssh -o BatchMode=yes "$host" "df -B1 --output=target,avail / /boot")" || return
  { read -r _ && read -r root_target root_free && read -r boot_target boot_free; } <<< "$usage" || true
  if [ "${root_target:-}" != / ] || [[ ! "${root_free:-}" =~ ^[0-9]+$ ]] ||
    [[ ! "${boot_free:-}" =~ ^[0-9]+$ ]]; then
    echo "df printed no free space for / and /boot: $usage" >&2
    return 1
  fi
  if [ "$boot_target" != /boot ]; then
    echo "the host has no /boot file system mounted (df reads /boot as $boot_target)" >&2
    return 1
  fi
  if [ "$root_free" -lt $((closure + headroom)) ]; then
    echo "the host's root file system has $root_free bytes free, less than the closure's $closure bytes and 2 GiB of headroom" >&2
    return 1
  fi
  if [ "$boot_free" -lt "$boot_floor" ]; then
    echo "the host's /boot has $boot_free bytes free, less than its floor of $boot_floor bytes; keep the last two generations with nix-env -p /nix/var/nix/profiles/system --delete-generations +2, so a rollback stays possible, then switch by hand, whose boot loader install removes the old entries" >&2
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
  check_compatibility check_gateway_major
  check_compatibility check_nixie_impd_major
  # both pins come from the snapshot, which the copy cannot change, so this check runs once
  check_compatibility bash "$(dirname "${BASH_SOURCE[0]}")/check-atc-secret-kinds.sh" \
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

# before the copy, so a full disk holds the switch before anything reaches the host
if [ -n "$unattended" ]; then
  hold_on_failure check_free_space
fi
echo "== copy to $host"
# the image's own ssh, which nix copy runs: nothing is fetched at run time, so the copy runs only
# what the pinned image holds. The image holds OpenSSH (10.3p1 in the pinned Nix 2.35.2, checked
# 2026-12-16 with `ssh -V` in the container).
docker run --rm --network host -v geoffcloud-nix-store:/nix \
  -v ~/.ssh/known_hosts:/root/.ssh/known_hosts:ro -e NIX_SSHOPTS="-o BatchMode=yes" \
  "$NIX_IMAGE" nix --extra-experimental-features nix-command copy --to "ssh://$host" "$built"

if [ -n "$unattended" ]; then
  hold_on_failure check_switch_plan
  hold_on_failure check_system_manifests
else
  warn_on_failure check_k3s_restart
fi

# as nixos-rebuild 26.11 (nix.py: set_profile, switch_to_configuration): the profile first, so a
# boot after a failed activation still picks the new system, then switch-to-configuration in its
# own unit, so it survives a dropped SSH. Between
# them it records which commit the system was built from, which the host's build lag check
# (nixos/modules/host-build-lag.sh) reads, because the store path does not hold the commit. All of
# it runs under the host's switch lock (host/activate-system.sh), which the unattended switch gives
# the commit that deployed/host held at the start to compare with what the host records.
check_compatibility check_gateway_major
check_compatibility check_nixie_impd_major
# before the activation reserves the pool, so a pool that comes up short leaves no guest running
# on ordinary pages beside it
if [ -n "$stop_ordinary_page_imps" ]; then
  bash "$(dirname "${BASH_SOURCE[0]}")/stop-ordinary-page-imps.sh" "$host"
fi
echo "== switch $host"
# The script travels on ssh's stdin, which the host's shell reads whole before systemd-run starts.
# The unit writes its output to the host's journal, never to the ssh session, so a lost connection
# leaves it to finish: with --pipe, a closed session would end its next write with a broken pipe
# partway through the activation. systemd-run --wait returns the unit's exit status; then the
# session prints the unit's own journal lines since it started, on stderr, and exits with that
# status. PATH reaches the unit, which runs nix-env and flock. OnFailure runs the alert, which
# reaches the owner when the runner is gone.
activate_status=0
ssh -o BatchMode=yes "$host" "script=\"\$(cat)\"; since=\"\$(date +%s)\"; NIXOS_INSTALL_BOOTLOADER=0 \
systemd-run -E PATH -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect \
--no-ask-password --wait --quiet --service-type=exec --unit=switch-geoffcloud \
-p OnFailure=switch-geoffcloud-alert.service bash -c \"\$script\" activate-system '$built' '$commit' \
'$recorded_commit'; status=\$?; journalctl --sync; journalctl -q -o cat --since \"@\$since\" \
_SYSTEMD_UNIT=switch-geoffcloud.service >&2; exit \"\$status\"" \
  < "$(dirname "${BASH_SOURCE[0]}")/host/activate-system.sh" || activate_status=$?
if [ "$activate_status" != 0 ]; then
  # the host's lock refused the activation (host/activate-system.sh)
  if [ "$activate_status" = 70 ] && [ -z "$unattended" ]; then
    echo "the host records another commit for its running system than deployed/host; when the host runs the tag's commit, record it, or move the tag to the commit the host records, then switch again (docs/runbooks/host-switches.md)" >&2
  fi
  exit "$activate_status"
fi

current="$(ssh -o BatchMode=yes "$host" readlink /run/current-system)"
if [[ "$current" != "$built" ]]; then
  echo "the host runs $current, not the built $built" >&2
  exit 1
fi
echo "== $host runs $current"
ssh -o BatchMode=yes "$host" systemctl --failed --no-legend --plain
bash "$(dirname "${BASH_SOURCE[0]}")/check-nixie-ready.sh" "$host"
bash "$(dirname "${BASH_SOURCE[0]}")/check-impd-artifacts.sh" "$host"
bash "$(dirname "${BASH_SOURCE[0]}")/check-hugetlb-pool.sh" "$host"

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
