# Replace a drive

Use this runbook when an alert names a worn or failed NVMe drive, or a ZFS pool that isn't online.
Both pools are mirrors, so the server runs on one drive while you replace the other. It is off while
OVH swaps the drive. Run the commands as root on `geoffcloud-ovh`. Only the commands in step 1 are
tested on this server.

## Swap the drive

1. Find the drive.

   ```bash
   zpool status
   lsblk -o NAME,SIZE,SERIAL,PARTLABEL,PARTUUID
   ```

   `zpool status` names each half of a pool by its partition's ID. Note the bad drive's serial
   number, the IDs of its second and third partitions, and its letter, `a` or `b`, from its
   partition labels. When the drive is gone from `lsblk`, take its serial from
   `nixos/hosts/geoffcloud-ovh/disko.nix`, and its partition IDs from `zpool status`. **Stop if the
   other drive isn't `ONLINE` in both pools**, because taking this one out can then lose `tank`.

2. Check that the last backups succeeded. Then get the owner's approval for the swap and its outage.
   When the drive is gone from `lsblk`, you can't erase it, so treat it as
   [a copied drive](./leak-response.md#decide-what-leaked), then go on to step 4. Otherwise take it
   out of use. `<boot_path>` is `/boot` for drive `a` and `/boot-fallback` for drive `b`.

   ```bash
   zpool offline rpool <old_system_partition_id> && zpool offline tank <old_tank_partition_id> &&
     umount <boot_path> && zpool status
   ```

   Expect both halves of the old drive `OFFLINE`, and both halves of the other drive `ONLINE`.
   **Stop here if a command failed or the other drive shows an error.**

3. The drive holds the data and the ZFS key together. When it still answers, get the owner's
   approval to erase it. The erase destroys everything on the drive you name, so first check that
   `<old_drive_id>` ends in the serial number from step 1, and that its second and third partitions
   have the IDs that `zpool status` now shows as `OFFLINE`. **Stop if either differs.**

   ```bash
   ls /dev/disk/by-id
   lsblk -o NAME,SERIAL,PARTLABEL,PARTUUID /dev/disk/by-id/<old_drive_id>
   zpool status
   ```

   Then erase it.

   ```bash
   nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#nvme-cli --command \
     nvme format /dev/disk/by-id/<old_drive_id> --ses=1
   ```

   Expect `Success` and no partitions on that drive in `lsblk`. When the drive doesn't answer, or
   the command fails, treat it as [a copied drive](./leak-response.md#decide-what-leaked).

4. Ask the owner to open a ticket with OVH for a drive swap, and to give the serial number of the
   drive to take out and of the one to keep. Never accept a reinstall as part of the swap. Expect
   the server to start from the drive that stayed.

5. Find the new drive with the `lsblk` command from step 1. Partition it like the old one, which
   erases it. Set `letter` to the old drive's letter.

   ```bash
   disk=/dev/disk/by-id/<new_drive_id>
   letter=<a_or_b>
   nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#gptfdisk --command sgdisk \
     --new=1:0:+1G --typecode=1:EF00 --change-name="1:disk-$letter-ESP" \
     --new=2:0:+100G --typecode=2:BF00 --change-name="2:disk-$letter-system" \
     --new=3:0:+370G --typecode=3:BF00 --change-name="3:tank-$letter" "$disk" &&
     udevadm settle && mkfs.vfat "/dev/disk/by-partlabel/disk-$letter-ESP" && mount <boot_path>
   ```

   Expect three partitions on the new drive in `lsblk`, and the EFI partition mounted.

6. Put the new halves into the pools.

   ```bash
   zpool replace rpool <old_system_partition_id> "/dev/disk/by-partlabel/disk-$letter-system"
   zpool replace tank <old_tank_partition_id> "/dev/disk/by-partlabel/tank-$letter"
   ```

   Expect `zpool status` to end with both pools `ONLINE` and a resilver with 0 errors. Keep the
   server running until then.

7. In a pull request, change the drive's serial, and its model if it differs, in
   `nixos/hosts/geoffcloud-ovh/disko.nix` and `nixos/checks/geoffcloud-ovh-eval.nix`. The switch
   holds, because the file sets the disk layout, so
   [switch by hand](./host-switches.md#switch-a-held-change). That installs the boot loader on the
   new drive. Expect `grub/grub.cfg` under both `/boot` and `/boot-fallback`.

## Change the system while a drive is missing

The server boots with either drive missing, but a switch then fails, because NixOS installs the boot
loader on both EFI partitions in turn and stops at the missing one. Replace the drive first when you
can. When you can't wait, use this way, which is untested and rolls nothing back by itself.

1. From a clean `main`, build the system and copy it to the server. The build prints the system's
   store path, and leaves the system in the `geoffcloud-nix-store` Docker volume.

   ```bash
   bun run ops:switch-host -- --build-only
   . scripts/nix-image.sh
   docker run --rm --network host -v geoffcloud-nix-store:/nix \
     -v ~/.ssh/known_hosts:/root/.ssh/known_hosts:ro -e NIX_SSHOPTS="-o BatchMode=yes" \
     "$NIX_IMAGE" nix --extra-experimental-features nix-command copy --to ssh://root@<geoffcloud_tailnet_address> <system_store_path>
   ```

2. Run this as root. It takes the same lock as a switch, and stops before it activates anything when
   the first entry in the boot menu of the remaining drive isn't the new system. `<boot_path>` is
   the EFI partition of the drive that is still there.

   ```bash
   systemd-run --unit=switch-by-hand --pipe --wait --setenv=PATH="$PATH" \
     bash -euo pipefail -s <system_store_path> <commit> <boot_path> <<'EOF'
   exec 9> /run/lock/switch-geoffcloud.lock
   flock -n 9
   state=/var/lib/host-build-lag
   . <(grep '^export INSTALL_BOOTLOADER=' "$1/bin/switch-to-configuration")
   sed '/^set -e$/d' "$INSTALL_BOOTLOADER" > /tmp/install-boot-loader
   nix-env -p /nix/var/nix/profiles/system --set "$1"
   bash /tmp/install-boot-loader "$1" 9>&- || true
   [ "$(grep -m 1 -o 'init=[^ ]*' "$3/grub/grub.cfg")" = "init=$1/init" ]
   tail -n 1 "$state/switches" > "$state/previous"
   rm -f "$state/impd-copy"
   echo "$2 $1" >> "$state/switches"
   "$1/bin/switch-to-configuration" test 9>&-
   EOF
   ```

   Expect exit status 0, which means that the remaining drive boots the new system first and that
   the activation succeeded. The install on the missing partition prints an error, which is
   harmless. If it stops before the activation, point the profile back with
   `nix-env -p /nix/var/nix/profiles/system --rollback`, and don't restart the server.

3. Run the four checks of [Grow the huge page pool](./host-switches.md#grow-the-huge-page-pool),
   step 4. Then move `deployed/host` to the commit, as step 5 of
   [Recover a failed switch](./host-switches.md#recover-a-failed-switch) says.
