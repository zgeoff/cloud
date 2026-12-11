# Host storage

The owner provisions the ZFS pool `tank` on the VM's data disk, which the NixOS installer leaves intact. At boot, NixOS tries to import the pool and unlock the encrypted storage. NixOS mounts storage for the k3s cluster on the host, while imp-host, the container that runs impd and the microVMs, mounts its own storage. If encrypted storage stays locked, systemd blocks startup for services that require it while the host can still boot to SSH.

```mermaid
flowchart TD
    Tank["Data disk · tank"] --> Cloud["Encryption root · tank/cloud"]
    Tank --> Imp["Encryption root · tank/imp"]
    Tank --> Mirror["Public Git mirrors · tank/git-mirror"]
    Cloud --> Rancher["Cluster volume · tank/cloud/rancher"]
    Cloud --> Secrets["Host credentials · tank/cloud/host-secrets"]
    Cloud --> Copies["impd database copies · tank/cloud/imp-db-backups"]
    Rancher --> K3s["k3s on the host"]
    Secrets --> Host["imp-host container"]
    Imp --> Host
```

An encryption root has a key that ZFS loads separately from the pool import. The two encryption roots use the same key file on the root disk, so NixOS can unlock them at boot without the owner present. See [backup and recovery](backup-and-recovery.md) for what the owner can recover and which keys to keep with the data.

## Dataset ownership

The owner creates the encrypted datasets and formats the cluster volume before NixOS can mount them. Keep `/dev/vdb` out of the installer disk layout so reinstalling the operating system preserves `tank`. If its dataset is missing, the Git mirror setup creates an unencrypted, quota-limited one for public repositories it can fetch again. It refuses to mount an existing dataset if it is encrypted or lacks `mountpoint=legacy`.

## k3s storage

NixOS mounts the cluster's ZFS block volume as ext4 at `/var/lib/rancher`. k3s stores its SQLite datastore there, and its local-path provisioner gives pods directories on the same filesystem. Space the volume reserves in `tank` is unavailable to impd for guests. NixOS exposes a directory on the same volume at `/etc/rancher` through a bind mount, so the admin kubeconfig and node password live on the disk that holds the cluster state. Keep the volume's device wait long enough to cover pool import and key loading, because the device appears after unlock.

The k3s service requires both mounts. It uses `AssertPathExists` to check that the CA certificate and SQLite datastore paths exist. A bind mount can create its source directory, and even a client-only k3s command can unpack binaries in the data directory, so directory checks cannot protect the cluster's identity or state.

## imp-host storage

Without the key check, the imp module creates its ZFS dataset when missing. On geoff.cloud, `imp-dataset-key.service` stops that setup if the dataset is missing, if it lacks its own encryption root, or if ZFS fails to load its key. Preserve that dependency so a failed key check blocks imp-host from starting.

The imp module requires `mountpoint=legacy`, which leaves mounting to the container. imp-host uses the host's `/dev/zfs` to ensure `tank/imp` is mounted at `/var/lib/imp`. If that mount fails, the container exits before impd can open its database on the underlying directory. Keep the dependency on the host credential bind as well, because unlocking `tank/imp` supplies impd's data while imp-host reads its startup credentials through a bind from `tank/cloud/host-secrets`.

## Failed unlocks and mounts

NixOS imports `tank` without loading either key. A failed unlock leaves the pool imported, and a missing key file can block both unlocks. NixOS marks the `tank/cloud` mounts `nofail` for boot, so the owner can still reach the host over SSH when the encrypted mounts fail. Services listed in `services.tank-cloud.requiredBy` still require their own mounts. The `tank/cloud` bind mounts require their source mounts, so they cannot point services at the underlying root disk when the encrypted filesystem is absent.

Keep mount checks on writers that run outside those service dependencies. By default, the imp DNS token, atc gateway credential and drift-check credential installers and the impd database copy command check their destination mount points. The copy command writes through a bind to `tank/cloud/imp-db-backups`, separate from the live database on `tank/imp`. A write to an underlying directory would leave plaintext on the root disk, where the restored mount would hide it.

After the owner restores the key, `tank-cloud.target` can bring up the cloud mounts without a reboot. Start any services still stopped, and preserve imp-host's separate dataset check and unlock.
