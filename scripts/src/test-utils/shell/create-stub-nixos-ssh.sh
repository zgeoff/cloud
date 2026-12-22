# shellcheck shell=bash
# create_stub_nixos_ssh <bin>: writes <bin>/ssh, a stand-in for ssh to the NixOS host that
# switch-geoffcloud.sh switches. It logs each call's argv as a JSON line to STUB_LOG and
# answers the remote commands the switch runs:
#
# - the kubectl exec into nixie-0 that runs nixie health: prints line <n> of STUB_NIXIE_REPORTS
#   for the n-th call, and its last line for every call after, each a report body as nixie's
#   server sends it, and exits 1 with kubectl's message for a report whose status is not ready.
#   With STUB_NIXIE_REPORTS unset, it fails as kubectl does for a pod that does not exist: "Error
#   from server (NotFound): pods "nixie-0" not found" on stderr and exit 1. While the host runs
#   STUB_BROKEN_SYSTEM, the system the last activation named, it prints a report whose imp_host
#   part is not ready instead, as a system nixie cannot start on would;
# - the activation, the systemd-run of host/activate-system.sh under the unit switch-geoffcloud,
#   whose script arrives on stdin and is saved to STUB_LOG with ".activate" appended. The unit
#   writes to the host's journal, and the session prints the unit's journal lines on stderr, so
#   every line below is on stderr. It prints nothing, or with STUB_ACTIVATE_REFUSED (the exit
#   status, 70 for a stale record and 75 for a held lock) fails as that script does, with its
#   "refused: …" line, or with STUB_ACTIVATE_FAILED_UNITS (unit names separated by spaces) fails
#   as switch-to-configuration-ng does when units failed: "warning: the following units failed:
#   <units>", the units sorted by their lower-case names and joined with ", "; then
#   STUB_ACTIVATE_STATUS, the `systemctl status` text of those units, when set; then exit 4, which
#   systemd-run --wait passes back. Those three apply to the activation of the system in the first
#   argument. The rollback, `activate-system --roll-back <failed system> <failed commit>`, switches
#   to STUB_PREVIOUS, the system the host recorded as running before the switch, and
#   /nix/store/pppppppppppppppppppppppppppppppp-nixos-system-geoffcloud-26.05.prev when that is
#   unset; it fails the same way with STUB_ROLLBACK_REFUSED and STUB_ROLLBACK_FAILED_UNITS. Each
#   activation that gets as far as switch-to-configuration writes its system to STUB_LOG with
#   ".system" appended, the system the host then runs. With STUB_ACTIVATE_MOVES_TAG ("<bare repository> <commit>") it
#   first points that repository's deployed/host tag at the commit, as a switch-host run that
#   finished meanwhile would;
# - `bash -s -- <system>`, host/read-system-manifest.sh on stdin: prints the file that
#   STUB_MANIFEST_RUNNING names for /run/current-system and STUB_MANIFEST_NEW for a store path,
#   and one default manifest for either when it is unset, or with STUB_MANIFEST_FAILED fails as
#   the script does for a path that is no system: "read-system-manifest: no NixOS system at
#   '<path>'" on stderr and exit 1;
# - `true`, the access check of check-switch-access.sh: prints nothing, or with
#   STUB_ACCESS_DENIED fails as OpenSSH does for a host that refuses the key:
#   "<destination>: Permission denied (publickey)." on stderr and exit 255, the form of the fatal
#   that OpenSSH's sshconnect2.c prints, "%s@%s: Permission denied (%s).", with the host's name;
#   not run against a real sshd;
# - `readlink /run/current-system`: prints STUB_CURRENT, or with STUB_SSH_DROP_AT_READLINK
#   drops the connection as OpenSSH reports a closed session (exit 255);
# - `systemctl --failed --no-legend --plain`: prints STUB_FAILED_UNITS, or with
#   STUB_FAILED_EXIT fails with systemctl's message and that code;
# - `podman exec imp-host impz info --json`: prints STUB_IMPD_INFO, impd's system info as JSON, and
#   an impd 8.21.0 report with no bad artifact when that is unset;
# - the hugetlb pool query of check-hugetlb-pool.sh: prints STUB_HUGETLB_RESERVED, the pages
#   vm.nr_hugepages reads back, and `0` when that is unset, then STUB_HUGETLB_CONFIGURED, the
#   vm.nr_hugepages line's value in /etc/sysctl.d/60-nixos.conf, on the next line, and nothing
#   when that is unset, as for a system that sets no pool;
# - `podman exec imp-host impz ls --json --builders`: prints STUB_IMPD_IMPS, the JSON array of
#   impd's imps and image builders, and `[]` when that is unset;
# - the `podman exec imp-host sh -c` loop of stop-ordinary-page-imps.sh that prints
#   `<id> <snapshot pages> <vm pages>` for each folder under /var/lib/imp/imps: prints
#   STUB_IMPD_IMP_PAGES, those lines, and nothing when that is unset;
# - `podman exec imp-host impz stop <name>`: prints nothing, as the script discards the stopped
#   imp's record;
# - with STUB_IMP_HOST_GONE, the info and imp listing commands fail as podman does for a
#   container that does not exist: 'Error: no container with name or ID "imp-host" found: no such container' on
#   stderr and exit 125, which ssh passes back.
#
# podman's line was checked against a real podman 5: `podman exec <a container that does not
# exist> true` printed 'Error: no container with name or ID "<name>" found: no such container'
# and exited 125. Not run against geoffcloud's podman. The info report's `artifacts` field takes
# the shape that impd 8.21.0 documents, which a case supplies whole.
#
# With STUB_SSH_PASS=1, a call after it is logged goes through print-ssh-pass-through.sh's
# guard: to the real ssh for a loopback destination, else exit 97. A call without
# `-o BatchMode=yes` or with an unknown remote command ends with exit 97 and "unexpected:
# <argv>" on stderr.
#
# The dropped session's line was checked on 2026-10-08 against OpenSSH's source and a real
# ssh: clientloop.c's quit_message("Connection to %s closed by remote host.") (line 805 at
# V_9_6_P1, line 804 at V_10_5_P1) appends CR LF, and ssh exits 255 when the session ends
# without an exit status. OpenSSH 10.5p1 printed exactly that line, with the host as given,
# and exited 255 when a loopback sshd's session process was killed mid-command. 9.6p1 (CI's
# ubuntu-24.04 runner) was not run; its source line is the same. Left open: the source prints
# this line only when the read fails with EPIPE, and "Read from remote host <host>: <error>"
# for other failures, so which line a real drop gives depends on how the connection ends.
#
# systemctl's line was checked on 2026-10-08 against systemd v260.4's source, the systemd of
# nixpkgs 4feb8eb8bf30f323a8a5d285f14ee51d6a7197b1 (nixos/flake.lock):
# src/systemctl/systemctl-util.c line 240 prints "Failed to list units: %s" with
# bus_error_message, and src/shared/main-func.h maps the negative error to exit 1. Not run
# against a real systemd, which needs a bus that times out. Left open: the reason is the bus
# error's own message when it carries one, else strerror(ETIMEDOUT), "Connection timed out".
#
# The failed switch was checked on 2026-10-08 against nixpkgs
# 4feb8eb8bf30f323a8a5d285f14ee51d6a7197b1 (nixos/flake.lock), whose
# nixos/modules/system/activation/switchable-system.nix links switch-to-configuration-ng as
# the only switch-to-configuration. Its pkgs/by-name/sw/switch-to-configuration-ng/src/main.rs
# (lines 2659-2673) sorts the failed units with sort_by_key(to_lowercase), prints
# eprintln!("warning: the following units failed: {}", units.join(", ")), spawns the new
# system's `systemctl status --no-pager --full <units>` with the switch's own stdout and
# stderr, ignores that command's status, and exits 4. Its "switching to system configuration
# … failed (status 4)" line goes to syslog (syslog::init, line 1829), not stderr. Left open:
# what `systemctl status` prints, which is systemd's and the units' own, so a case supplies it;
# and the lines a real switch prints before the warning on every run, failed or not
# ("activating the configuration...", the activate script's own output, "reloading user units
# for <user>..." for each logged-in user, "restarting sysinit-reactivation.target"), which
# depend on the host's state and which the stand-in leaves out on both paths.
# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/print-ssh-pass-through.sh"

create_stub_nixos_ssh() {
  local bin="$1"
  {
    echo '#!/usr/bin/env bash'
    cat << 'STUB'
printf '%s\0' ssh "$@" | jq -cRs 'split("\u0000")[:-1]' >> "$STUB_LOG"
if [ "$1 $2" != "-o BatchMode=yes" ]; then echo "unexpected: $*" >&2; exit 97; fi
STUB
    print_ssh_pass_through
    cat << 'STUB'
case "${*:4}" in
  "k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health")
    if [ -n "${STUB_BROKEN_SYSTEM:-}" ] && [ "$(cat "$STUB_LOG.system" 2> /dev/null)" = "$STUB_BROKEN_SYSTEM" ]; then
      echo '{"status":"degraded","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd refused the client"}}}'
      echo 'command terminated with exit code 1' >&2
      exit 1
    fi
    if [ -z "${STUB_NIXIE_REPORTS+set}" ]; then
      echo 'Error from server (NotFound): pods "nixie-0" not found' >&2
      exit 1
    fi
    calls="$(grep -cF 'k3s kubectl -n nixie exec nixie-0' "$STUB_LOG")"
    total="$(printf '%s\n' "$STUB_NIXIE_REPORTS" | wc -l)"
    report="$(printf '%s\n' "$STUB_NIXIE_REPORTS" | sed -n "$((calls < total ? calls : total))p")"
    printf '%s\n' "$report"
    # nixie health exits 1 unless the server answers ready, and kubectl says so on stderr
    if [[ "$report" != '{"status":"ready"'* ]]; then
      echo 'command terminated with exit code 1' >&2
      exit 1
    fi
    ;;
  'script="$(cat)"; since="$(date +%s)"; NIXOS_INSTALL_BOOTLOADER=0 systemd-run -E PATH '*'--unit=switch-geoffcloud -p OnFailure=switch-geoffcloud-alert.service bash -c "$script" activate-system '*)
    cat > "$STUB_LOG.activate"
    arguments="${*:4}"
    arguments="${arguments#*activate-system }"
    read -ra arguments <<< "${arguments%%;*}"
    system="${arguments[0]}"
    if [ "$system" = --roll-back ]; then
      system="${STUB_PREVIOUS:-/nix/store/pppppppppppppppppppppppppppppppp-nixos-system-geoffcloud-26.05.prev}"
      refused="${STUB_ROLLBACK_REFUSED:-}"
      failed_units="${STUB_ROLLBACK_FAILED_UNITS:-}"
    else
      refused="${STUB_ACTIVATE_REFUSED:-}"
      failed_units="${STUB_ACTIVATE_FAILED_UNITS:-}"
    fi
    if [ -n "${STUB_ACTIVATE_MOVES_TAG:-}" ]; then
      read -r tag_repo tag_commit <<< "$STUB_ACTIVATE_MOVES_TAG"
      git --git-dir="$tag_repo" update-ref refs/tags/deployed/host "$tag_commit"
    fi
    if [ -n "$refused" ]; then
      echo "refused: the host rejected the switch" >&2
      exit "$refused"
    fi
    printf '%s\n' "$system" > "$STUB_LOG.system"
    if [ -n "$failed_units" ]; then
      read -ra failed <<< "$failed_units"
      sorted="$(for unit in "${failed[@]}"; do printf '%s\t%s\n' "${unit,,}" "$unit"; done |
        LC_ALL=C sort -s -t $'\t' -k1,1 | cut -f2 | paste -sd, - | sed 's/,/, /g')"
      echo "warning: the following units failed: $sorted" >&2
      if [ -n "${STUB_ACTIVATE_STATUS:-}" ]; then printf '%s\n' "$STUB_ACTIVATE_STATUS" >&2; fi
      exit 4
    fi
    ;;
  "bash -s -- /run/current-system"|"bash -s -- '/nix/store/"*"'")
    cat > /dev/null
    if [ -n "${STUB_MANIFEST_FAILED:-}" ]; then
      system="${4##* }"
      echo "read-system-manifest: no NixOS system at '${system//\'/}'" >&2
      exit 1
    fi
    if [ "${*:4}" = "bash -s -- /run/current-system" ]; then manifest="${STUB_MANIFEST_RUNNING:-}"; else manifest="${STUB_MANIFEST_NEW:-}"; fi
    if [ -n "$manifest" ]; then
      cat "$manifest"
    else
      cat << 'MANIFEST'
kernel /nix/store/kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk-linux-6.18/bzImage
initrd /nix/store/iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii-initrd/initrd
kernel-params init=/nix/store/system/init console=ttyS0
bootloader /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-install-systemd-boot.sh
file fstab 5555555555555555555555555555555555555555555555555555555555555555
unit sshd.service 2222222222222222222222222222222222222222222222222222222222222222
unit tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333
unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444
MANIFEST
    fi
    ;;
  "true")
    if [ -n "${STUB_ACCESS_DENIED:-}" ]; then
      echo "$3: Permission denied (publickey)." >&2
      exit 255
    fi
    ;;
  "readlink /run/current-system")
    if [ -n "${STUB_SSH_DROP_AT_READLINK:-}" ]; then
      printf 'Connection to %s closed by remote host.\r\n' "${3#*@}" >&2
      exit 255
    fi
    printf '%s\n' "$STUB_CURRENT"
    ;;
  "systemctl --failed --no-legend --plain")
    if [ -n "${STUB_FAILED_EXIT:-}" ]; then
      echo "Failed to list units: Connection timed out" >&2
      exit "$STUB_FAILED_EXIT"
    fi
    if [ -n "${STUB_FAILED_UNITS:-}" ]; then printf '%s\n' "$STUB_FAILED_UNITS"; fi
    ;;
  "podman exec imp-host impz info --json")
    if [ -n "${STUB_IMP_HOST_GONE:-}" ]; then
      echo 'Error: no container with name or ID "imp-host" found: no such container' >&2
      exit 125
    fi
    default_info='{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}'
    printf '%s\n' "${STUB_IMPD_INFO:-$default_info}"
    ;;
  "sysctl -n vm.nr_hugepages; sed -n 's/^vm\\.nr_hugepages=//p' /etc/sysctl.d/60-nixos.conf")
    printf '%s\n' "${STUB_HUGETLB_RESERVED:-0}"
    if [ -n "${STUB_HUGETLB_CONFIGURED:-}" ]; then printf '%s\n' "$STUB_HUGETLB_CONFIGURED"; fi
    ;;
  "podman exec imp-host impz ls --json --builders")
    if [ -n "${STUB_IMP_HOST_GONE:-}" ]; then
      echo 'Error: no container with name or ID "imp-host" found: no such container' >&2
      exit 125
    fi
    printf '%s\n' "${STUB_IMPD_IMPS:-[]}"
    ;;
  "podman exec imp-host sh -c 'cd /var/lib/imp/imps && for d in *; do s=4K; v=4K; grep -qs \"\\\"hugePages\\\": \\\"2M\\\"\" \"\$d/snapshot/meta.json\" && s=2M; grep -qs \"\\\"hugePages\\\": \\\"2M\\\"\" \"\$d/vm.json\" && v=2M; echo \"\$d \$s \$v\"; done'")
    if [ -n "${STUB_IMPD_IMP_PAGES:-}" ]; then printf '%s\n' "$STUB_IMPD_IMP_PAGES"; fi
    ;;
  "podman exec imp-host impz stop "*) ;;
  *) echo "unexpected: $*" >&2; exit 97 ;;
esac
STUB
  } > "$bin/ssh"
  chmod +x "$bin/ssh"
}
