# Manage the encrypted cloud datasets

After you replace the data disk, create `tank/cloud`. Leave room for guest disks when you grow the k3s volume. If you boot the host and storage stays locked, restore the key and mounts before starting services. Run the host commands as root on `geoffcloud`. See [host storage](../architecture/data/host-storage.md) for the mount and service dependencies.

## Create the datasets

1. A queued mount can start a filesystem check as soon as the volume appears. Check
   `zpool status tank` and `zfs list tank/cloud`. Expect the intended replacement pool online
   and `tank/cloud` absent. Cancel any queued k3s, rancher mount or filesystem check jobs by
   ID from `systemctl list-jobs`. If the key is missing, [restore it](#if-the-key-fails-to-load-at-boot).
   Expect a root-owned, mode `0400` key and no queued jobs for the volume.

2. A reservation takes space from guests even on an empty volume. Size the cluster and its workload
   data, then use the guest capacity calculation in [Grow the rancher zvol](#grow-the-rancher-zvol)
   with the full reservation.
   Substitute the total size for `<size>`.

   ```bash
   zfs create -o encryption=aes-256-gcm -o keyformat=hex \
     -o keylocation=file:///var/lib/zfs-keys/tank.key -o compression=lz4 -o mountpoint=legacy tank/cloud &&
   zfs create -o mountpoint=legacy tank/cloud/host-secrets &&
   zfs create -o mountpoint=legacy tank/cloud/imp-db-backups &&
   zfs create -V <size> tank/cloud/rancher
   ```

   Expect `zfs get -r encryptionroot tank/cloud` to show `tank/cloud` for all four datasets.
   If creation stops part way, inspect what exists and create only the missing datasets.

3. Formatting erases the named device. After `udevadm settle`, resolve
   `/dev/zvol/tank/cloud/rancher` with `readlink -f`. Verify that the resolved `/dev/zdN` is
   the volume you created in this recovery. Check for mounts and signatures with `lsblk` and
   `wipefs --no-act`. Stop if you find either.
   Give the owner the device path and get approval to erase it.

   ```bash
   mkfs.ext4 -q -L rancher /dev/zvol/tank/cloud/rancher
   ```

   Expect `blkid` to report `TYPE="ext4"` and `LABEL="rancher"`. After an interrupted format,
   inspect any filesystem you find. Get approval before formatting again.

4. Starting services on empty storage can create new state. Return to
   [Recover the data disk](./restore-geoff-cloud.md#recover-the-data-disk) at the mount step. Expect the datasets and binds
   mounted before restoring state.

## Grow the rancher zvol

1. An oversized reservation can leave too little space for guests. Confirm that the ext4 device
   from `findmnt --mountpoint /var/lib/rancher` matches the resolved zvol path. Record its size
   with `df`. Check the volume size and reservation with
   `zfs get volsize,refreservation tank/cloud/rancher`.

   Use `zfs list -Hp -o used,avail tank/imp` to estimate capacity. Subtract the added reservation,
   including metadata, from both `avail` and `used + avail`. Expect both the projected free space
   and the free space at eviction to fit a 20 GiB builder above impd's reserve.
   Use the larger of 5 GiB and 5% of projected capacity for the reserve. For eviction, multiply
   projected capacity by `(100 - IMP_IMAGE_EVICT_HIGH_PERCENT) / 100`. Read the thresholds in
   `nixos/hosts/geoffcloud/configuration.nix`. If eviction starts too late, lower both thresholds
   by the same number of points through a host change first. If free space still falls short,
   choose a smaller increase or stop.

2. Shrinking the device can truncate ext4. Get approval for the exact increase. Run
   `zfs set volsize=<size> tank/cloud/rancher` with the larger **total** size, then
   `zfs set refreservation=auto tank/cloud/rancher`. Expect the larger size and full reservation.
   If either command fails, read both properties and finish the increase before touching ext4.
   Recheck guest headroom with the measured figures.

3. Resizing the wrong device changes its filesystem. Recheck the mount against the volume path,
   then run `resize2fs /dev/zvol/tank/cloud/rancher` with ext4 mounted. Expect a larger
   `Size` from `df -h /var/lib/rancher`. If the resize fails, leave the zvol enlarged and check
   the kernel journal. Get approval to stop k3s and unmount ext4 if it needs offline repair.

## If the key fails to load at boot

1. Tailscale logs remote command lines. From a checkout on a workstation with vault access, send the existing
   `zfs-tank-key` password over SSH stdin. Ask the owner to unlock the vault if needed.
   [Finish any interrupted rotation](./leak-response.md#change-the-zfs-key) first.

   ```bash
   op read --no-newline op://cloud/zfs-tank-key/password | bun run ops:host -- '
     set -eu
     install -d -m 0700 /var/lib/zfs-keys
     key=$(mktemp /var/lib/zfs-keys/tank.key.XXXXXX)
     trap "rm -f -- \"$key\"" EXIT
     cat > "$key"
     test "$(wc -c < "$key")" -eq 64
     LC_ALL=C grep -Eq "^[0-9A-Fa-f]{64}$" "$key"
     chmod 0400 "$key"
     mv -T -- "$key" /var/lib/zfs-keys/tank.key
     echo ok
   '
   ```

   Expect `ok`. If the transfer fails, confirm the vault item and retry. If you came from
   [Create the datasets](#create-the-datasets), return there.

2. Writes through a missing mount can land on the root disk. Run
   `systemctl start tank-cloud.target` once the key file is in place. Expect the mounts in
   [Switch and check](#switch-and-check). On failure, check the journal for
   `tank-cloud-key.service` and the failed mount. Create a missing bind source only after
   verifying its backing mount. Retry the failed mount and check it again.

3. Starting k3s with the wrong state can bring up the wrong cluster. Check the original CA
   certificate and SQLite datastore before starting k3s. Before starting imp-host, start
   `imp-dataset-key.service` and expect `zfs get keystatus tank/imp` to report `available`.
   If that fails, check the unit's journal and leave imp-host stopped. Once the checks pass,
   start the units that were running before the failure. Expect each to be `active`.
   If k3s was running, expect `k3s kubectl get nodes` to show `Ready`. Inspect failed units
   before retrying them.

## Switch and check

1. An active target alone does not prove that every mount is present. Before starting services or
   writing data, use `findmnt --mountpoint <path>` for each mount and bind in
   `services.tank-cloud`. Expect each bind to use its declared backing filesystem, including the
   same ext4 device at `/etc/rancher` and `/var/lib/rancher`. If a mount is missing, return to
   [the unlock procedure](#if-the-key-fails-to-load-at-boot) at step 2.
