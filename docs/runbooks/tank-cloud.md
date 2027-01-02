# Manage the encrypted cloud datasets

After you make a new data pool, create `tank/cloud`. Leave room for guest disks when you grow the
k3s volume. If storage stays locked after boot, restore the key and mounts before starting services.
Run the host commands as root on `geoffcloud-ovh`. See
[host storage](../architecture/data/host-storage.md) for the mount and service dependencies.

## Create the datasets

1. Check `zpool status tank` and `zfs list tank/cloud`. Expect the intended replacement pool online
   and `tank/cloud` absent. Use the IDs from `systemctl list-jobs` to cancel any queued k3s, rancher
   mount or filesystem check jobs. A queued mount can start a filesystem check as soon as the volume
   appears. If the key is missing, [stage it](#stage-the-key). Expect a root-owned, mode `0400` key
   and no queued jobs for the volume.

2. Size the volume for the cluster and its workload data. Use the full reservation in the guest
   capacity calculation in [Grow the rancher zvol](#grow-the-rancher-zvol) because even an empty
   volume reserves space guests could use. Substitute the total size for `<size>`.

   ```bash
   zfs create -o encryption=aes-256-gcm -o keyformat=hex \
     -o keylocation=file:///var/lib/zfs-keys/tank.key -o compression=lz4 -o mountpoint=legacy tank/cloud &&
   zfs create -o mountpoint=legacy tank/cloud/host-secrets &&
   zfs create -o mountpoint=legacy tank/cloud/imp-db-backups &&
   zfs create -V <size> tank/cloud/rancher
   ```

   Expect `zfs get -r encryptionroot tank/cloud` to show `tank/cloud` for all four datasets. If
   creation stops before all four datasets exist, check which ones exist and create only the missing
   ones. `zfs create -V` holds the volume's space with a `refreservation`. The service
   `grow-cluster-storage` changes it to a `reservation` once the volume is mounted.

3. Formatting erases the named device. After `udevadm settle`, resolve
   `/dev/zvol/tank/cloud/rancher` with `readlink -f`. Verify that the resolved `/dev/zdN` points to
   the volume you created in this recovery. Check for mounts and signatures with `lsblk` and
   `wipefs --no-act`. Stop if you find either. Ask the owner: "May I format `<device_path>`?
   Anything on it is lost." Format it only after a yes.

   ```bash
   mkfs.ext4 -q -L rancher /dev/zvol/tank/cloud/rancher
   ```

   Expect `blkid` to report `TYPE="ext4"` and `LABEL="rancher"`. After an interrupted format,
   inspect any filesystem you find. Before you format again, ask the owner the same question and
   wait for a yes.

4. Resume [Recover the data pool](./restore-geoff-cloud.md#recover-the-data-pool) at the mount step.
   Expect the datasets and bind mounts in place before you restore state. Services can create new
   state if you start them on empty storage.

## Grow the rancher zvol

1. On OVH, raise `services.clusterStorage.minimumSizeGiB` in
   [the host configuration](../../nixos/hosts/geoffcloud-ovh/cluster-storage.nix) to the new
   **total** in GiB. Get the owner's approval for that size on the pull request. The
   [host switch](../architecture/deployment/host-switches.md) grows the mounted filesystem online. A
   lower minimum leaves the disk at its current size.

2. Check `journalctl -b -u grow-cluster-storage`,
   `zfs get volsize,reservation,refreservation tank/cloud/rancher` and `df -h /var/lib/rancher`.
   Expect a successful run, a volume at least as large as the minimum, a `reservation` larger than
   the volume, a `refreservation` of `none` and a filesystem that fills the device.

3. If the service reports too little space, estimate guest capacity with
   `zfs list -Hp -o used,avail tank/imp`. Subtract the added reservation, including metadata, from
   both `avail` and `used + avail`. Make sure a 20 GiB builder fits above impd's reserve both after
   the increase and at the eviction threshold. Use the larger of 5 GiB and 5% of projected capacity
   for the reserve. For eviction, multiply projected capacity by
   `(100 - IMP_IMAGE_EVICT_HIGH_PERCENT) / 100`. Read the thresholds in
   `nixos/hosts/geoffcloud/configuration.nix`. If eviction starts too late, lower both thresholds by
   the same number of points through a host change first. If free space still falls short, choose a
   smaller increase or stop.

4. If growth stops partway, leave the larger volume in place. Check the journal and resolve the
   failure. If the host rolled back, retry the [host switch](./host-switches.md). Otherwise run
   `systemctl restart grow-cluster-storage`. Repeat step 2. If ext4 needs offline repair, stop k3s
   and unmount it.

## Stage the key

Send the `zfs-tank-key` password over SSH standard input because Tailscale logs remote command
lines. Run the command from a checkout on a workstation with vault access.

```bash
set -o pipefail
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

Expect `ok`. If the transfer fails, confirm the vault item and retry.

## If the key fails to load at boot

1. [Finish any interrupted rotation](./leak-response.md#change-the-zfs-key) first. Then
   [stage the key](#stage-the-key).
2. Once the key file is in place, run `systemctl start tank-cloud.target`. Expect the mounts in
   [Switch and check](#switch-and-check). If the command fails, check the journal for
   `tank-cloud-key.service` and the failed mount. Before you create a missing bind source, verify
   its backing mount because writes through a missing mount can land on the root disk. Retry the
   failed mount and verify that it is in place.

3. Before starting k3s, check the original CA certificate and SQLite datastore. If you start k3s
   with the wrong state, you can bring up the wrong cluster. Before starting imp-host, start
   `imp-dataset-key.service` and expect `zfs get keystatus tank/imp` to report `available`. If the
   unit fails to start or the check fails, check the unit's journal and leave imp-host stopped. Once
   the checks pass, start the units that were running before the failure. Expect each to be
   `active`. If k3s was running, expect `k3s kubectl get nodes` to show `Ready`. Inspect failed
   units before retrying them.

## Switch and check

1. Before starting services or writing data, use `findmnt --mountpoint <path>` for each mount and
   bind in `services.tank-cloud`, even if the target is active. Expect each bind to use its declared
   backing filesystem, including the same ext4 device at `/etc/rancher` and `/var/lib/rancher`. If a
   mount is missing, return to [the unlock procedure](#if-the-key-fails-to-load-at-boot) at step 2.
