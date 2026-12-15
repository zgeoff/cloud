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
#   bootloader       the installer that switch-to-configuration runs to update /boot, the store path
#                    its wrapper exports as INSTALL_BOOTLOADER (nixpkgs' switchable-system.nix), which
#                    changes with the bootloader's settings, such as the EFI mount point
#   activate         the sha256 of the system's activation script with each store path's hash
#                    removed, so a rebuild with the same snippets hashes the same, and a changed
#                    snippet, which can stop a unit with no line in the dry-activate plan, does not
#   file <path> <sha256>
#                    each file under etc/fstab, etc/ssh, etc/tailscale, etc/default/tailscaled and
#                    etc/nftables*
#   unit <name> <sha256>
#                    each systemd unit file of sshd, tailscale, nftables, firewall and cloud-host,
#                    each mount, automount and swap unit, and each file of their drop-in folders
#                    (<unit>.d/<file>), where NixOS puts the settings of a unit that a package
#                    already ships, such as tailscaled's
#
# The unit files and rule scripts embed the store paths of the binaries and the rules they run, so
# a new openssh, Tailscale, nftables or rule set changes a hash. It fails (exit 1) when the system
# is missing, and whenever a read, a hash or a folder listing fails or a value is empty, with what
# failed on stderr. It never prints a line for a fact it could not read, so a failure can never
# leave two manifests that agree only on a missing line.
set -euo pipefail

if [ "$#" != 1 ] || [ ! -d "$1/etc" ]; then
  echo "read-system-manifest: no NixOS system at '${1:-}'" >&2
  exit 1
fi
system="$1"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() {
  echo "read-system-manifest: $1" >&2
  exit 1
}

# resolve <link>: the path the system's link resolves to, which must exist
resolve() {
  readlink -e "$system/$1" || fail "cannot resolve $system/$1"
}

# read_text <file>: the file's text, which must be readable
read_text() {
  cat "$1" || fail "cannot read $1"
}

# hash_file <path>: the file's sha256
hash_file() {
  local sum
  sum="$(sha256sum -- "$1")" || fail "cannot hash $1"
  sum="${sum%% *}"
  if [[ ! "$sum" =~ ^[0-9a-f]{64}$ ]]; then fail "sha256sum printed no hash for $1"; fi
  echo "$sum"
}

# Each value is a checked assignment before its line prints: a failure inside a command
# substitution that is an argument of echo would print the line with an empty value.
kernel="$(resolve kernel)"
echo "kernel $kernel"
initrd="$(resolve initrd)"
echo "initrd $initrd"
params="$(read_text "$system/kernel-params")"
if [ -z "$params" ]; then fail "$system/kernel-params is empty"; fi
echo "kernel-params $params"
sysctl="$(read_text "$system/etc/sysctl.d/60-nixos.conf")"
pages="$(sed -n 's/^vm\.nr_hugepages=//p' <<< "$sysctl" | tail -n 1)"
echo "nr-hugepages ${pages:-none}"

wrapper="$system/bin/switch-to-configuration"
wrapper_text="$(read_text "$wrapper")"
installers="$(sed -n "s|^export INSTALL_BOOTLOADER='\(/nix/store/[^']*\)'\$|\1|p" <<< "$wrapper_text")"
count="$(grep -c . <<< "$installers" || true)"
if [ "$count" != 1 ]; then
  fail "$wrapper sets INSTALL_BOOTLOADER to one store path $count times, not once"
fi
echo "bootloader $installers"

normalised="$(sed -E 's|/nix/store/[a-z0-9]{32}-|/nix/store/|g' "$system/activate")" ||
  fail "cannot read $system/activate"
activate_sum="$(printf '%s\n' "$normalised" | sha256sum)"
echo "activate ${activate_sum%% *}"

# hash_listed <key> <listing>: a "<key> <path> <sha256>" line for each path of a NUL-separated
# listing, in byte order
hash_listed() {
  local key="$1" path sum
  LC_ALL=C sort -z "$2" > "$2.sorted" || fail "cannot sort $2"
  while IFS= read -r -d '' path; do
    sum="$(hash_file "$path")"
    echo "$key ${path#./} $sum"
  done < "$2.sorted"
}

cd "$system/etc"
starts=()
for start in fstab ssh tailscale default/tailscaled nftables.conf nftables; do
  # a dangling link is listed too, so find fails on it rather than passing it over
  if [ -e "$start" ] || [ -L "$start" ]; then starts+=("$start"); fi
done
find -L "${starts[@]}" -type f -print0 > "$work/files" || fail "cannot list the access files of $system/etc"
hash_listed file "$work/files"

if [ ! -d systemd/system ]; then fail "$system/etc/systemd/system is no folder"; fi
cd systemd/system
find -L . -maxdepth 2 -type f \( -path './sshd*' -o -path './tailscale*' -o -path './nftables*' \
  -o -path './firewall*' -o -path './cloud-host*' -o -path './*.mount' -o -path './*.mount.d/*' \
  -o -path './*.automount' -o -path './*.automount.d/*' -o -path './*.swap' -o -path './*.swap.d/*' \) \
  -print0 > "$work/units" || fail "cannot list the units of $system/etc/systemd/system"
hash_listed unit "$work/units"
