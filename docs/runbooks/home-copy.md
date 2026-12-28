# Copy the encrypted cloud datasets to the home server

`geoffcloud-ovh` sends three datasets of `tank/cloud` to the pool `bulk` on the home server,
`geoffcloud-home`, each night. The sends are raw, so the copies stay encrypted and the home server
holds no key. Use this runbook to check the copy, start a new one when an old one stops taking
increments, replace the sender's key, or restore from the copy. Run the commands as root on the
server that each step names, or on a workstation where a step says so.

The originals are on `geoffcloud-ovh`. `bulk` is one disk with no mirror.

## What is copied

| Dataset           | What it holds                                                             |
| ----------------- | ------------------------------------------------------------------------- |
| `host-secrets`    | the host's secrets                                                        |
| `imp-db-backups`  | the copies of impd's database                                             |
| `cluster-volumes` | `k3s/server` and `k3s/storage` of k3s's volume, less the excluded volumes |

Each run fills `cluster-volumes` from a snapshot of k3s's volume, `tank/cloud/rancher`, and never
sends that volume itself. Expect the files in the copy to be as a power cut would leave them.

Each run leaves out these volumes:

- pepys' derived store, which pepys rebuilds from its event log;
- Prometheus' history, which is not copied at all.

To exclude a volume, add a shell pattern for its folder name under `/var/lib/rancher/k3s/storage` to
the sender's option `excludedVolumes`. When a pattern matches no folder, the run fails for
`cluster-volumes`, sends the other datasets and leaves the old copy. Then fix the pattern.
`cluster-volumes` takes up to 30 GiB on `tank`, the option `clusterVolumesQuota`.

When the run can't copy one dataset, it still sends the others, and the unit ends as failed.

## Replace the sender's key or a server

Follow these steps when the sender's key leaks or is lost, or after you reinstall either server.
While the old key is still good, skip steps 1, 2, 3 and 6. The sender signs in on port 2222 of the
home server, because Tailscale SSH answers on port 22 and ignores the key.

1. On `geoffcloud-ovh`, run `findmnt --mountpoint /var/lib/tank-cloud/host-secrets`. Expect one line
   for `tank/cloud/host-secrets`. Stop if it prints nothing, because the key would land in the clear
   on the root disk.
2. Make a new key beside the old one, and print its public half.

   ```bash
   cd /var/lib/tank-cloud/host-secrets &&
   install -d -m 0700 home-copy &&
   ssh-keygen -t ed25519 -N '' -C home-copy -f home-copy/ssh-key.new &&
   cat home-copy/ssh-key.new.pub
   ```

3. In [the home server's configuration](../../nixos/hosts/geoffcloud-home/configuration.nix), set
   `senderPublicKey` to the public half. Put only that half in the repo.
4. After a reinstall of the home server, read `/etc/ssh/ssh_host_ed25519_key.pub` on that server
   itself. Never take the key from `ssh-keyscan`, because it prints the key of whatever server
   answers. Set `receiver.hostPublicKey` in
   [the sender's configuration](../../nixos/hosts/geoffcloud-ovh/home-copy.nix) to that key.
5. Merge the change, and [switch the home server by hand](./home-server.md#switch-by-hand), because
   the `Host` run holds a change to root's SSH keys. When you changed `receiver.hostPublicKey`, wait
   for the `Host` run to switch `geoffcloud-ovh` too.
6. On `geoffcloud-ovh`, put the new key in place of the old one.

   ```bash
   cd /var/lib/tank-cloud/host-secrets/home-copy &&
   mv ssh-key.new ssh-key &&
   mv ssh-key.new.pub ssh-key.pub
   ```

7. On `geoffcloud-ovh`, run `systemctl restart home-copy-sender.service`, which stops a run that
   still has the old key. The command returns when the copy ends. Expect no error, and a new
   snapshot of each dataset on the home server, as [Check it](#check-it) shows.

The first send of each dataset is a full one. A send that the connection or its 3 hour limit cuts
off leaves nothing on the home server, and the next run starts it again from the beginning. A run
doesn't start a send over 10 GiB. To allow one, follow
[Send more than the limit](#send-more-than-the-limit).

## Check it

On `geoffcloud-ovh`, check the timer, the log since yesterday and the metrics.

```bash
systemctl list-timers home-copy-sender.timer
journalctl -u home-copy-sender --since yesterday
cat /var/lib/node-exporter/textfile/home_copy.prom
```

To run a copy now, run `systemctl start --no-block home-copy-sender.service`.

Read `home_pool_healthy` as the state of each pool of the home server when a run last asked. A run
that can't ask keeps the last answer and fails.

On the home server, list the copies. Expect the newest snapshot of each dataset to be from the last
run.

```bash
zfs list -t snapshot -o name,creation,used -s createtxg -r bulk/geoffcloud
```

The receiver keeps every snapshot under 30 days old and the newest 7 of each dataset.

Never load a key on a dataset under `bulk/geoffcloud`, mount one, or take a snapshot of one. Each
later increment applies only to a copy that is as the last receive left it.

## Send more than the limit

A run fails for a dataset whose send `zfs` estimates to be over 10 GiB, the option `maxSendGiB`, so
that a surprise doesn't fill the home connection for days. Read the size in the log, and find out
what grew before you raise the limit.

To let one run send it, on `geoffcloud-ovh` set a higher limit in GiB, run the copy and take the
limit away. The copy command returns when the run ends. The file is under `/run`, so a reboot
removes it too.

```bash
mkdir -p /run/systemd/system/home-copy-sender.service.d &&
printf '[Service]\nEnvironment=MAX_SEND_GIB=40\n' \
  > /run/systemd/system/home-copy-sender.service.d/one-run-send-limit.conf &&
systemctl daemon-reload &&
systemctl start home-copy-sender.service
rm /run/systemd/system/home-copy-sender.service.d/one-run-send-limit.conf && systemctl daemon-reload
```

Each dataset's send still stops after 3 hours.

## Make room to copy the cluster volume

A run fails for `cluster-volumes` when the reservation of `tank/cloud/rancher` has less than a tenth
of the volume's size left. During the copy, a snapshot holds the volume's old data, and the cluster
writes into the rest of the reservation.

1. On `geoffcloud-ovh`, run
   `zfs get volsize,reservation,refreservation,used,usedbysnapshots tank/cloud/rancher`.
2. If `refreservation` isn't `none` or `reservation` is smaller than `volsize`, read
   `journalctl -b -u grow-cluster-storage` and fix what stopped it. Then run
   `systemctl restart grow-cluster-storage`. Expect `refreservation` to be `none`.
3. If `usedbysnapshots` isn't zero, list the snapshots with
   `zfs list -t snapshot tank/cloud/rancher`. The run removes its own `home-copy-*` snapshots. Get
   the owner's approval before you destroy any other.
4. If the volume's own data fills the reservation, run `fstrim -v /var/lib/rancher` to return the
   blocks of deleted files. If that frees too little,
   [grow the volume](./tank-cloud.md#grow-the-rancher-zvol).
5. Run `systemctl start --no-block home-copy-sender.service`. Expect a new snapshot of
   `cluster-volumes` on the home server.

## Set an incompatible copy aside

Do this when a run fails for one dataset because:

- `geoffcloud-ovh` has no bookmark for the receiver's newest copy. It keeps the newest 60, so this
  happens after about 60 runs with no good copy, or when the dataset was made again.
- the receive says that the destination has been modified since its most recent snapshot.
- the receiver says that the dataset exists with no `home-copy-*` snapshot.

Rename the old copy. Never delete it, because it holds history that the new copy won't have.

1. On the home server, run `pgrep -af 'zfs receive'`. Expect nothing. Wait for a running receive to
   end.
2. Rename the copy, with today's date in place of `<date>`.

   ```bash
   zfs rename bulk/geoffcloud/<dataset> bulk/geoffcloud/<dataset>-aside-<date>
   ```

3. Run `zfs list -o name,used,quota -r bulk/geoffcloud`. The old copy counts toward the quota of
   `bulk/geoffcloud`, so check that the quota has room for a second full copy.
4. On `geoffcloud-ovh`, run `systemctl start --no-block home-copy-sender.service`. Expect a full
   send, and a new `bulk/geoffcloud/<dataset>` once it ends.

## Restore a dataset

You can follow these steps even when `geoffcloud-ovh` is lost. You restore into a scratch dataset on
the home server, and the copy stays as it is. Log in to the home server with your own SSH key.

1. From a workstation with vault access, stage the ZFS key in memory on the home server. It is the
   key that [Stage the key](./tank-cloud.md#stage-the-key) sends to `geoffcloud-ovh`.

   ```bash
   set -o pipefail
   op read --no-newline op://cloud/zfs-tank-key/password |
     ssh root@geoffcloud-home 'umask 077; cat > /run/home-copy-restore.key'
   ```

2. Pick a snapshot from the list in [Check it](#check-it), and send it back raw to a scratch
   dataset.

   ```bash
   set -o pipefail
   zfs create -p -o mountpoint=none bulk/restore &&
   zfs send -w bulk/geoffcloud/<dataset>@<snapshot> | zfs receive -u bulk/restore/<dataset>
   ```

3. Load the key for the scratch dataset. A child sent alone is its own encryption root.

   ```bash
   zfs load-key -L file:///run/home-copy-restore.key bulk/restore/<dataset>
   ```

4. Check that the scratch dataset holds the same snapshot. Expect one value twice.

   ```bash
   zfs get -H -o value guid bulk/geoffcloud/<dataset>@<snapshot> bulk/restore/<dataset>@<snapshot>
   ```

   While `geoffcloud-ovh` still has its bookmark,
   `zfs get -H -o value guid 'tank/cloud/<dataset>#<snapshot>'` there prints the same value.

5. Mount the scratch dataset read-only, and read your files under `/mnt/home-copy-restore`. A send
   carries no property of the dataset, so set `acltype` to see the files' ACLs.

   ```bash
   mkdir -p /mnt/home-copy-restore &&
   zfs set acltype=posix mountpoint=legacy bulk/restore/<dataset> &&
   mount -t zfs -o ro bulk/restore/<dataset> /mnt/home-copy-restore
   ```

   The nightly impd database copies are the `nightly-<time>` directories of `imp-db-backups`. Pick
   one with `integrity ok` in its `COPY-INFO`, because a failed run can leave a directory with no
   good copy.

6. Remove the scratch dataset and the key. Check the name, because `zfs destroy` can't be undone.

   ```bash
   umount /mnt/home-copy-restore &&
   zfs unload-key bulk/restore/<dataset> &&
   zfs destroy -r bulk/restore/<dataset> &&
   rm /run/home-copy-restore.key
   ```

## Restore one cluster volume

Put one volume of `cluster-volumes` back on a running `geoffcloud-ovh`. These steps replace what the
volume holds now.

1. Follow steps 1 to 5 of [Restore a dataset](#restore-a-dataset) for `cluster-volumes`. The volumes
   are the folders of `/mnt/home-copy-restore/storage`, each named `pvc-<id>_<namespace>_<claim>`.
   pepys' derived store and Prometheus' history are not there: pepys rebuilds its store from the
   event log, and Prometheus starts a new history.
2. On `geoffcloud-ovh`, find the folder that the claim uses now under
   `/var/lib/rancher/k3s/storage`. A claim made again has a new `<id>`.
3. Stop the workload that mounts the claim, and wait until its pod is gone.

   ```bash
   k3s kubectl -n <namespace> scale <kind>/<name> --replicas=0
   k3s kubectl -n <namespace> get pods
   ```

4. Move the volume's folder aside, and make an empty one in its place.

   ```bash
   cd /var/lib/rancher/k3s/storage &&
   mv <folder> /var/lib/rancher/before-restore-<folder> &&
   mkdir <folder>
   ```

5. From a workstation, copy the folder back.

   ```bash
   set -o pipefail
   ssh root@geoffcloud-home \
     'tar -C /mnt/home-copy-restore/storage/<copied folder> --acls --xattrs --numeric-owner -cf - .' |
     ssh root@geoffcloud-ovh \
       'tar -C /var/lib/rancher/k3s/storage/<folder> --acls --xattrs --xattrs-include="*" --numeric-owner -xpf -'
   ```

6. Start the workload again with the number of replicas it had, and check that it serves its data.

   ```bash
   k3s kubectl -n <namespace> scale <kind>/<name> --replicas=<count>
   ```

7. Remove the scratch dataset and the key, as step 6 of [Restore a dataset](#restore-a-dataset)
   says. Once you no longer need the old folder, remove `/var/lib/rancher/before-restore-<folder>`.
