# Manage the encrypted cloud datasets

If an imported replacement pool lacks `tank/cloud`, create the datasets because NixOS expects them to exist. Grow the cluster's volume when `/var/lib/rancher` runs low on space. If the host boots but cannot unlock its storage, restore the key before starting the services. See [host storage](../architecture/data/host-storage.md) for how the host unlocks and mounts the datasets.

## Create the datasets

Work as root on `geoffcloud`. If the pool contains `tank/cloud`, inspect the existing datasets before proceeding. Format only a volume you created in this procedure.

1. Check the key file and pool before creating anything.

   ```bash
   stat -c '%U %a %s' /var/lib/zfs-keys/tank.key
   zpool get -H -o value feature@encryption tank
   zfs list tank/cloud
   ```

   Expect `root 400 64`, encryption `enabled` or `active`, and no `tank/cloud` dataset. If the key is missing, restore it using step 1 of [If the key fails to load at boot](#if-the-key-fails-to-load-at-boot).

2. Create the encryption root, its two filesystems and the reserved block volume.

   ```bash
   zfs create -o encryption=aes-256-gcm -o keyformat=hex \
     -o keylocation=file:///var/lib/zfs-keys/tank.key -o compression=lz4 -o mountpoint=legacy tank/cloud &&
   zfs create -o mountpoint=legacy tank/cloud/host-secrets &&
   zfs create -o mountpoint=legacy tank/cloud/imp-db-backups &&
   zfs create -V 60G tank/cloud/rancher &&
   zfs get -H -o name,value -r encryptionroot tank/cloud
   ```

   Expect all four datasets to report `tank/cloud` as their encryption root.

3. Formatting erases the device you name. Confirm that `/dev/zvol/tank/cloud/rancher` points to the volume you created.

   ```bash
   udevadm settle &&
   mkfs.ext4 -q -L rancher /dev/zvol/tank/cloud/rancher &&
   blkid /dev/zvol/tank/cloud/rancher
   ```

   Expect `TYPE="ext4"` and `LABEL="rancher"`.

4. Follow [Lose the data disk](./lost-disk.md#lose-vdb). Create the source directories for the bind mounts on the mounted filesystems. Before starting k3s, restore its CA certificate and SQLite datastore.

## Grow the rancher zvol

Grow the filesystem online as root on `geoffcloud`. Leave room for imp guests when you increase the volume's reservation.

1. Check that `/var/lib/rancher` uses ext4. Compare the device paths in the first two commands' output and confirm they match. Record the filesystem size, volume size and available pool space.

   ```bash
   findmnt -n -o SOURCE,FSTYPE --mountpoint /var/lib/rancher
   readlink -f /dev/zvol/tank/cloud/rancher
   df -h /var/lib/rancher
   zfs get -H -o value volsize tank/cloud/rancher
   zfs list -o name,used,avail tank
   ```

   Choose a larger total size. Make sure `AVAIL` covers the increase and leaves room for the reservation's metadata.

2. Shrinking the volume cuts off part of ext4 and can destroy data. Replace `80G` with the larger total size you chose in step 1.

   ```bash
   zfs set volsize=80G tank/cloud/rancher &&
   zfs set refreservation=auto tank/cloud/rancher &&
   zfs get -H -o property,value volsize,refreservation tank/cloud/rancher
   ```

   Expect the new volume size and a reservation that covers the volume and its metadata.

3. Grow ext4 to use the enlarged volume.

   ```bash
   resize2fs /dev/zvol/tank/cloud/rancher &&
   df -h /var/lib/rancher
   ```

   Expect a larger filesystem in the `Size` column.

4. Calculate guest space at the image eviction threshold.

   ```bash
   zfs list -Hp -o used,avail tank/imp
   ```

   Add `used` and `avail` to get the capacity in bytes. Multiply the capacity by `(100 - IMP_IMAGE_EVICT_HIGH_PERCENT) / 100` to get the free space when eviction starts. To find the space available to guests, subtract impd's reserve from that free space. The reserve is the larger of 5 GiB and 5% of capacity. impd aims to free `(IMP_IMAGE_EVICT_HIGH_PERCENT - IMP_IMAGE_EVICT_LOW_PERCENT) / 100` of capacity. impd can free less if too few images qualify.

5. Open a pull request to update the capacity figures beside the eviction settings in `nixos/hosts/geoffcloud/configuration.nix`. If eviction starts with less than 20 GiB above the reserve, lower the high setting until a builder's 20 GiB disk fits. Lower the low setting by the same number of percentage points to preserve the gap.

## If the key fails to load at boot

1. From your workstation, restore the key from 1Password. Send it over SSH on stdin because Tailscale logs remote command lines.

   ```bash
   op read --no-newline op://cloud/zfs-tank-key/password | ssh root@geoffcloud '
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

   Expect `ok` after the host installs the validated file. If you do not get `ok`, check the 1Password item and retry before starting any services.

2. Start the mounts and then the services as root on `geoffcloud`.

   ```bash
   systemctl start tank-cloud.target &&
   systemctl start k3s.service imp-host.service atc-daemon.service imp-host-dns-token.path
   ```

   Expect the dataset mounts and bind mounts. When you start imp-host, the host retries unlocking `tank/imp` separately.

3. If preview was running before the unlock failed and is now stopped, run `systemctl start preview.service`. If the impd tunnel connector was running before the failure and is now stopped, run `systemctl start cloudflared-impz.service`. Expect `active` for each service you start.

4. [Check the mounts and services](#switch-and-check). If a key is still unavailable, read the journal for `tank-cloud-key.service` or `imp-dataset-key.service`.

## Switch and check

Run these checks as root on `geoffcloud` after a [host switch](./workflows.md#switch-the-host) or key recovery.

1. Check both keys and the mounts.

   ```bash
   zfs get -H -o name,value keystatus tank/cloud tank/imp
   for path in /var/lib/tank-cloud/{host-secrets,imp-db-backups} /var/lib/rancher \
     /var/lib/imp-host/secrets /var/lib/atc-daemon-secrets /root/imp-db-backups /etc/rancher; do
     findmnt -n -o TARGET,SOURCE,FSTYPE --mountpoint "$path"
   done
   ```

   Expect both keys to be `available` and a mount for each path. Expect ZFS for the secrets and backups and the same ext4 device for `/var/lib/rancher` and the bind at `/etc/rancher`. If a key is unavailable, [follow the key recovery steps](#if-the-key-fails-to-load-at-boot). If both keys are available and a mount is missing, run `systemctl start tank-cloud.target` and check again.

2. Check the services and the cluster.

   ```bash
   systemctl is-active k3s.service imp-host.service atc-daemon.service imp-host-dns-token.path
   k3s kubectl get nodes
   ```

   Expect each unit to be `active` and the node to be `Ready`.
