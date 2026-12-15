#!/usr/bin/env bash
# Build geoffcloud's NixOS system from a clean checkout of main, then switch the host to it.
# Run it from the repo:
#
#   bash scripts/switch-geoffcloud.sh               # build, then switch
#   bash scripts/switch-geoffcloud.sh --build-only  # build and print the system path
#   bash scripts/switch-geoffcloud.sh --stop-ordinary-page-imps  # the hugetlb pool's window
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
host="${GEOFFCLOUD_HOST:-root@geoffcloud}"

case "${1:-switch}" in
  switch) ;;
  --build-only) mode=--build-only ;;
  --stop-ordinary-page-imps) stop_ordinary_page_imps=1 ;;
  *)
    echo "usage: switch-geoffcloud.sh [--build-only | --stop-ordinary-page-imps]" >&2
    exit 2
    ;;
esac

repo="$(git rev-parse --show-toplevel)"
snapshot="$(mktemp -d)"

# the archive and a check's captured stderr sit beside the snapshot, so neither reaches the build
teardown() {
  rm -rf "$snapshot" "$snapshot.tar" "$snapshot.said"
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

# A k3s restart can keep nixie down for minutes, so the switch asks the copied system which units
# its activation would stop or restart, and warns when k3s.service is one of them
# (scripts/check-k3s-restart.sh). It runs switch-to-configuration dry-activate as nixos-rebuild
# dry-activate does (nix.py: switch_to_configuration), which changes nothing on the host and
# prints its lists on stderr. An ssh or dry-activate failure returns its output and exit code, so
# warn_on_failure names it rather than reading it as no restart.
check_k3s_restart() {
  local plan status=0
  plan="$(ssh -o BatchMode=yes "$host" "NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E LOCALE_ARCHIVE \
    -E NIXOS_INSTALL_BOOTLOADER -E NIXOS_NO_CHECK --collect --no-ask-password --wait --pipe --quiet \
    --service-type=exec --unit=switch-geoffcloud-dry-activate '$built/bin/switch-to-configuration' \
    dry-activate" 2>&1)" || status=$?
  if [ "$status" != 0 ]; then
    printf '%s\n' "$plan" >&2
    return "$status"
  fi
  bash "$(dirname "${BASH_SOURCE[0]}")/check-k3s-restart.sh" <<< "$plan"
}

verified_commit=""
require_clean_main
commit="$verified_commit"
git -C "$repo" archive -o "$snapshot.tar" "$commit"
tar -x -f "$snapshot.tar" -C "$snapshot"
rm -f "$snapshot.tar"

# --build-only reaches no host, so it runs none of the checks
if [[ "$mode" == switch ]]; then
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
docker run --rm --network host -v geoffcloud-nix-store:/nix \
  -v ~/.ssh/known_hosts:/root/.ssh/known_hosts:ro -e NIX_SSHOPTS="-o BatchMode=yes" \
  "$NIX_IMAGE" nix --extra-experimental-features "nix-command flakes" shell nixpkgs#openssh \
  -c nix --extra-experimental-features nix-command copy --to "ssh://$host" "$built"

warn_on_failure check_k3s_restart

# as nixos-rebuild 26.11 (nix.py: set_profile, switch_to_configuration): the profile first, so a
# boot after a failed activation still picks the new system, then switch-to-configuration in its
# own unit, so it survives a dropped SSH. Between
# them it records which commit the system was built from, which the host's build lag check
# (nixos/modules/host-build-lag.sh) reads, because the store path does not hold the commit.
warn_on_failure check_gateway_major
warn_on_failure check_nixie_impd_major
# before the activation reserves the pool, so a pool that comes up short leaves no guest running
# on ordinary pages beside it
if [ -n "$stop_ordinary_page_imps" ]; then
  bash "$(dirname "${BASH_SOURCE[0]}")/stop-ordinary-page-imps.sh" "$host"
fi
echo "== switch $host"
ssh -o BatchMode=yes "$host" "nix-env -p /nix/var/nix/profiles/system --set '$built' \
  && mkdir -p /var/lib/host-build-lag && echo '$commit $built' >> /var/lib/host-build-lag/switches \
  && NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E LOCALE_ARCHIVE -E NIXOS_INSTALL_BOOTLOADER \
    -E NIXOS_NO_CHECK --collect --no-ask-password --wait --pipe --quiet \
    --service-type=exec --unit=switch-geoffcloud '$built/bin/switch-to-configuration' switch"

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

# The tag records the commit the host runs, and the last activation decides that, so the push forces
# the tag even when an earlier switch left it on a later commit. A failed push fails the switch with
# git's exit code and the command that moves the tag by hand, because the host runs the commit.
push_status=0
git -C "$repo" push -q --force origin "$commit:refs/tags/deployed/host" || push_status=$?
if [[ "$push_status" != 0 ]]; then
  echo "$host runs ${commit:0:7}, but deployed/host did not move; move it with" \
    "\`git push --force origin $commit:refs/tags/deployed/host\`" >&2
  exit "$push_status"
fi
echo "== deployed/host moved to $commit"
