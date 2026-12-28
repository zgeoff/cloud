# Host storage

The host's two NVMe drives each hold the same three partitions: an EFI partition, half of the
mirrored system pool `rpool`, and half of the mirrored data pool `tank`. Either drive can fail
without losing data or stopping the host. The owner provisions `tank` once, and a reinstall of the
operating system leaves it intact. At boot, NixOS tries to import the pool and attempts each unlock
only after a successful import. NixOS mounts k3s storage on the host. imp-host, the container that
runs impd and the microVMs, mounts its own storage. If encrypted storage stays locked, the owner can
still reach the host over SSH. Systemd blocks startup for services that require the locked storage.

```mermaid
flowchart TD
    Tank["Third partition of each drive · tank"] --> Cloud["Encryption root · tank/cloud"]
    Tank --> Imp["Encryption root · tank/imp"]
    Tank --> Mirror["Public Git mirrors · tank/git-mirror"]
    Cloud --> Rancher["Cluster volume · tank/cloud/rancher"]
    Cloud --> Secrets["Host credentials · tank/cloud/host-secrets"]
    Cloud --> Copies["impd database copies · tank/cloud/imp-db-backups"]
    Rancher --> K3s["k3s on the host"]
    Secrets --> Host["imp-host container"]
    Imp --> Host
```

An encryption root has a key that ZFS loads separately from the pool import. NixOS can unlock both
encryption roots at boot without the owner present because both use the same key file on `rpool`,
which isn't encrypted. A drive that leaves the server therefore carries the data and its key
together. See [backup and recovery](backup-and-recovery.md) for what the owner can recover and which
keys to keep with the data.

## Dataset ownership

Create the encrypted datasets and format the cluster volume before NixOS mounts them. Keep the third
partition of each drive out of the installer disk layout so reinstalling the operating system
preserves `tank`. If the Git mirror dataset is missing, the Git mirror setup creates an unencrypted
dataset for public repositories it can fetch again and sets a quota on the dataset. The setup
refuses to mount an existing dataset that is encrypted or lacks `mountpoint=legacy`.

## k3s storage

NixOS mounts the cluster's ZFS block volume as ext4 at `/var/lib/rancher`. k3s stores its SQLite
datastore there, and its local-path provisioner gives pods directories on the same filesystem. impd
cannot use the space reserved for the cluster volume in `tank` for guests. NixOS bind-mounts a
directory from the same volume at `/etc/rancher`, so the admin kubeconfig and node password live on
the disk that holds the cluster state. Allow time for pool import and key loading when NixOS waits
for the volume's device, because the device appears after unlock.

On the OVH host, NixOS grows the mounted volume and ext4 to a minimum size. ZFS reserves space for
the volume even when the filesystem is empty. The reservation counts the volume's snapshots, so the
nightly copy to the home server can snapshot the volume when guests have filled the rest of the
pool. While that snapshot exists, ZFS guarantees the cluster's writes only the part of the
reservation that the volume doesn't use, so the copy leaves the volume out when that part is small.
Before growing the volume, the host checks that impd can still fit a builder above its reserve, both
after growth and when image eviction starts. A rollback leaves the larger volume in place because
shrinking it could truncate ext4.

The k3s service requires both mounts. Systemd checks only whether the CA certificate and SQLite
datastore paths exist. A bind mount can create its source directory, and even a client-only k3s
command can unpack binaries in the data directory, so directory checks cannot protect the cluster's
identity or state.

## imp-host storage

Keep imp-host dependent on `imp-dataset-key.service` so a failed key check blocks startup. On
geoff.cloud, the check stops the imp module's setup if the dataset is missing, the dataset lacks its
own encryption root, or ZFS fails to load the key. Without the check, the imp module creates its ZFS
dataset if it is missing.

The imp module requires `mountpoint=legacy`, which leaves mounting to the container. imp-host uses
the host's `/dev/zfs` to ensure `tank/imp` is mounted at `/var/lib/imp`. If that mount fails, the
container exits before impd can open its database in the underlying directory. The host's own
`/var/lib/imp` is empty. impd gets its data from the unlocked `tank/imp`. Keep imp-host dependent on
the bind mount from `tank/cloud/host-secrets` because the container reads its startup credentials
there.

## Failed unlocks and mounts

NixOS imports `tank` without loading either key. If an unlock fails, the pool stays imported. A
missing key file can block both unlocks. NixOS marks the `tank/cloud` mounts `nofail` for boot, so
the owner can still reach the host over SSH when the encrypted mounts fail. Services listed in
`services.tank-cloud.requiredBy` still require their own mounts. Keep each `tank/cloud` bind mount
dependent on its source mount so services cannot use the underlying system pool when the encrypted
filesystem is absent.

Keep mount checks on commands that write outside those service dependencies. By default, the impd
database copy command checks its destination mount point. So do the installers for the imp DNS
token, atc gateway credential and drift-check credential. The copy command writes through a bind
mount to `tank/cloud/imp-db-backups`, separate from the live database on `tank/imp`. Writing to an
underlying directory would leave plaintext on the system pool, where a restored mount would hide it.

After you restore the key, start `tank-cloud.target` to bring up the cloud mounts without a reboot.
Start any services still stopped. Preserve imp-host's separate dataset check and unlock.
