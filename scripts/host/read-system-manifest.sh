#!/usr/bin/env bash
# Prints the manifest of one NixOS system on the host, for scripts/compare-system-manifests.sh. The
# switch sends it on ssh's stdin, as `bash -s -- <system>`, and runs it as root:
#
#   bash read-system-manifest.sh <system, a path such as /run/current-system>
#
# One "<key> <value>" line per fact, with no secret in any value:
#
#   kernel, initrd   the store path each symlink of the system resolves to
#   kernel-params    the kernel command line the bootloader adds
#   nr-hugepages     the huge page pool the system's sysctl configuration sets, or none
#   file <path> <sha256>
#                    each file under etc/ssh, etc/tailscale, etc/default/tailscaled and etc/nftables*
#   unit <name> <sha256>
#                    each systemd unit file of sshd, tailscale, nftables, firewall and cloud-host,
#                    and each file of their drop-in folders (<unit>.d/<file>), which is where NixOS
#                    puts the settings of a unit that a package already ships, such as tailscaled's
#
# The unit files and rule scripts embed the store paths of the binaries and the rules they run, so
# a new openssh, Tailscale, nftables or rule set changes a hash. It fails (exit 1) when the system
# is missing, and with a short message when a file it reads is unreadable.
set -euo pipefail

if [ "$#" != 1 ] || [ ! -d "$1/etc" ]; then
  echo "read-system-manifest: no NixOS system at '${1:-}'" >&2
  exit 1
fi
system="$1"

echo "kernel $(readlink -f "$system/kernel")"
echo "initrd $(readlink -f "$system/initrd")"
echo "kernel-params $(cat "$system/kernel-params")"
echo "nr-hugepages $(sed -n 's/^vm\.nr_hugepages=//p' "$system/etc/sysctl.d/60-nixos.conf" 2> /dev/null | tail -n 1 || true)"

hash_file() {
  sha256sum "$1" | cut -d' ' -f1
}

cd "$system/etc"
while IFS= read -r -d '' path; do
  echo "file ${path#./} $(hash_file "$path")"
done < <(find -L ssh tailscale default/tailscaled nftables.conf nftables -type f -print0 2> /dev/null | LC_ALL=C sort -z | sed -z 's|^|./|')

if [ -d systemd/system ]; then
  cd systemd/system
  while IFS= read -r -d '' path; do
    echo "unit ${path#./} $(hash_file "$path")"
  done < <(find -L . -maxdepth 2 -type f \( -path './sshd*' -o -path './tailscale*' -o -path './nftables*' -o -path './firewall*' -o -path './cloud-host*' \) -print0 | LC_ALL=C sort -z)
fi
