#!/usr/bin/env bash
# Installs a system's boot loader while one of the OVH server's drives is missing. NixOS writes the
# EFI partitions in turn and stops at one that isn't mounted, so its own install fails, and can leave
# the remaining drive on its old boot menu. This runs the same steps for each mounted EFI partition
# and skips the other. It runs over SSH's stdin (docs/runbooks/ovh-server.md) with one argument, the
# system's store path.
set -euo pipefail

system=$(readlink -f "$1")
installer=$(sed -n "s/^export INSTALL_BOOTLOADER='\(.*\)'$/\1/p" "$system/bin/switch-to-configuration")
if [ ! -x "$installer" ]; then
  echo "install-boot-loader: $system names no boot loader installer" >&2
  exit 1
fi

# the installer holds one line per mirror: perl, NixOS's install-grub.pl and the mirror's settings
mapfile -t steps < <(grep 'install-grub\.pl' "$installer")
installed=0
for step in "${steps[@]}"; do
  read -r perl script settings _ <<< "$step"
  esp=$(sed -n 's/.*name="bootPath"[^/]*value="\([^"]*\)".*/\1/p' <(tr -d '\n' < "$settings"))
  if ! mountpoint -q "$esp"; then
    echo "install-boot-loader: skipped $esp, which is not mounted"
    continue
  fi
  # bash reads this script from stdin, so nothing it runs may
  "$perl" "$script" "$settings" "$system" < /dev/null
  echo "install-boot-loader: installed $esp"
  installed=$((installed + 1))
done
if [ "$installed" = 0 ]; then
  echo "install-boot-loader: no EFI partition is mounted, so nothing was installed" >&2
  exit 1
fi
