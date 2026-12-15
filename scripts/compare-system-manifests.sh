#!/usr/bin/env bash
# Holds an unattended host switch whose new system changes boot, storage or access on the host. It
# compares the manifests that host/read-system-manifest.sh printed for the running system and the
# new one:
#
#   bash scripts/compare-system-manifests.sh <running manifest> <new manifest>
#
# A manifest holds one "<key> <value>" line per fact: the kernel, the initrd, the kernel
# parameters, the huge page pool, the bootloader installer, a hash of the activation script, and a
# hash of the mount table, each mount unit and each file that decides access (the sshd and
# Tailscale configuration and units, and the nftables rules). A new kernel, initrd or parameter set
# needs a reboot or a snapshot, a changed pool needs a guest stop plan, a new bootloader installer
# or mount table can leave the host unbootable, a changed activation script can stop a unit with no
# line in the dry-activate plan, and a changed access file can lock the owner out, even when no unit
# restarts, because nftables reloads its rules in place.
#
# It exits 0 and prints nothing when the two manifests are the same. It exits 3 and prints
# "held: <why>" on stderr, with each differing line, when they differ, and when it cannot compare:
# a missing, empty or unreadable manifest, one that lacks a line every manifest of this host holds,
# one that holds a key twice, such as "kernel" or "unit sshd.service", and one with a line of no known form, such as an empty value or a hash
# that is no sha256. Anything else is a usage error (exit 2).
set -euo pipefail

if [ "$#" != 2 ]; then
  echo "usage: compare-system-manifests.sh <running manifest> <new manifest>" >&2
  exit 2
fi

hold() {
  echo "held: $1" >&2
  exit 3
}

# the keys every manifest holds once
singles=(kernel initrd kernel-params nr-hugepages bootloader activate)
# the files and units every manifest of this host holds
required=(
  'file fstab'
  'unit sshd.service'
  'unit tailscaled.service'
  'unit nftables.service'
)
# the form of each line: a path, a non-empty value, a pool size, or a sha256
forms=(
  '^(kernel|initrd|bootloader) /[^ ]+$'
  '^kernel-params [^ ].*$'
  '^nr-hugepages ([0-9]+|none)$'
  '^activate [0-9a-f]{64}$'
  '^(file|unit) [^ ]+ [0-9a-f]{64}$'
)

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

side=0
for file in "$1" "$2"; do
  side=$((side + 1))
  if [ ! -s "$file" ]; then
    hold "$file holds no manifest, so the switch cannot compare the systems"
  fi
  cat "$file" > "$work/$side" || hold "$file cannot be read, so the switch cannot compare the systems"
  while IFS= read -r line; do
    known=
    for form in "${forms[@]}"; do
      if [[ "$line" =~ $form ]]; then known=1; fi
    done
    if [ -z "$known" ]; then
      hold "$file has a line of no form the switch knows, so it cannot compare the systems: \"$line\""
    fi
  done < "$work/$side"
  for key in "${singles[@]}"; do
    count="$(grep -c "^$key " "$work/$side" || true)"
    if [ "$count" = 0 ]; then
      hold "$file has no \"$key\" line, so the switch cannot compare the systems"
    elif [ "$count" != 1 ]; then
      hold "$file has $count \"$key\" lines, not one, so the switch cannot compare the systems"
    fi
  done
  for key in "${required[@]}"; do
    if ! grep -q "^$key " "$work/$side"; then
      hold "$file has no \"$key\" line, so the switch cannot compare the systems"
    fi
  done
  # every form above checked that a file or unit line has three fields, the first two its key
  repeated="$(grep -E '^(file|unit) ' "$work/$side" | cut -d ' ' -f 1-2 | LC_ALL=C sort | uniq -c |
    awk '$1 != 1 { print $1 " \"" $2 " " $3 "\""; exit }')" ||
    hold "cannot count the file and unit lines of $file"
  if [ -n "$repeated" ]; then
    hold "$file has ${repeated%% *} ${repeated#* } lines, not one, so the switch cannot compare the systems"
  fi
  LC_ALL=C sort "$work/$side" > "$work/$side.sorted" || hold "cannot sort $file"
done

status=0
changes="$(diff "$work/1.sorted" "$work/2.sorted")" || status=$?
if [ "$status" = 1 ]; then
  {
    echo "held: the new system changes boot, storage or access on the host (< running, > new):"
    printf '%s\n' "$changes" | grep -E '^[<>]' | sed 's/^/  /'
  } >&2
  exit 3
elif [ "$status" != 0 ]; then
  hold "diff could not compare the manifests (exit $status)"
fi
