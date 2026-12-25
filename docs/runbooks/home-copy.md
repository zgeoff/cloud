# Copy the encrypted cloud datasets to the home server

Once [turned on](#turn-it-on), `geoffcloud` sends three datasets of `tank/cloud` to the pool `bulk`
on the home server, `geoffcloud-home`, each night. The sends are raw, so the copies stay encrypted
and the home server holds no key. Use this runbook to turn the copy on, check it, start a new copy
when an old one stops taking increments, or restore from it. Run the commands as root on the server
each step names.

The originals are on `geoffcloud`. `bulk` is one disk with no mirror.

## What is copied

| Dataset           | What it holds                                                             |
| ----------------- | ------------------------------------------------------------------------- |
| `host-secrets`    | the host's secrets                                                        |
| `imp-db-backups`  | the copies of impd's database                                             |
| `cluster-volumes` | `k3s/server` and `k3s/storage` of k3s's volume, less the excluded volumes |

Each run fills `cluster-volumes` from a snapshot of k3s's volume, `tank/cloud/rancher`, and never
sends that volume itself. Its files are what a power cut would leave.

Two volumes are excluded:

- pepys' derived store, which pepys rebuilds from its event log;
- Prometheus' history, which is not copied at all.

The sender's option `excludedVolumes` holds shell patterns on the folder names under
`/var/lib/rancher/k3s/storage`. When a pattern matches no folder, the run fails for
`cluster-volumes`, sends the other datasets and leaves the old copy. Then fix the pattern.
`cluster-volumes` takes up to 30 GiB on `tank`, the option `clusterVolumesQuota`.

## Turn it on

Turning it on takes two changes to the repo: one for the home server's receiver, then one for the
sender and the alerts.

1. On `geoffcloud`, run `findmnt --mountpoint /var/lib/tank-cloud/host-secrets`. Expect one line for
   `tank/cloud/host-secrets`. Stop if it prints nothing, because the key would land in the clear on
   the root disk.
2. Make the sender's key on the encrypted dataset, and print its public half.

   ```bash
   install -d -m 0700 /var/lib/tank-cloud/host-secrets/home-copy &&
   ssh-keygen -t ed25519 -N '' -f /var/lib/tank-cloud/host-secrets/home-copy/ssh-key &&
   cat /var/lib/tank-cloud/host-secrets/home-copy/ssh-key.pub
   ```

   Put only the public half in the repo. The private key stays in this file.

3. Get the owner's review of the tailnet policy diff, then [apply it](./prod-apply.md). It lets
   `tag:cloud` reach port 22 of the home server.
4. In the home server's configuration, import `nixos/modules/home-copy-receiver.nix`, enable
   `services.home-copy-receiver` and set `senderPublicKey` to the public half. Merge that change and
   switch the home server.
5. From `geoffcloud`, ask the receiver about its pools. When SSH asks you to accept the host key,
   compare the fingerprint with what `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` prints on
   the home server.

   ```bash
   ssh -i /var/lib/tank-cloud/host-secrets/home-copy/ssh-key root@geoffcloud-home pools
   ```

   Expect `rpool healthy`, `fast healthy` and `bulk healthy`.

6. Read `/etc/ssh/ssh_host_ed25519_key.pub` on the home server itself. Never take the key from
   `ssh-keyscan`, which believes whatever answers.
7. Open the second change, and merge it:
   - import `nixos/modules/home-copy-sender.nix` on `geoffcloud` and enable
     `services.home-copy-sender`;
   - set `receiver.hostPublicKey` to the key you read;
   - set `databaseCopyCommand` to the packaged `copy-impd-db-host` with the label `nightly`;
   - add the alert rules that `infra/observability/build-home-copy-alert-rules.ts` builds to the
     `geoff-cloud` group.
8. After the first run that the timer starts, at 03:30 Melbourne time, list the copies as
   [Check it](#check-it) says. Expect a snapshot of each dataset whose name carries that run's time
   in UTC.

The first send of each dataset is a full one. A send that the connection or its 3 hour limit cuts
off leaves nothing on the home server, and the next run starts it again from the beginning. A send
over 10 GiB is not started, as [Send more than the limit](#send-more-than-the-limit) says.

## Check it

On `geoffcloud`:

```bash
systemctl list-timers home-copy-sender.timer
journalctl -u home-copy-sender --since yesterday
cat /var/lib/node-exporter/textfile/home_copy.prom
```

To run a copy now, run `systemctl start --no-block home-copy-sender.service`. A run that fails one
dataset still copies the others, and the unit ends as failed.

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
that a surprise doesn't fill the home connection for days. The log names the size. Find out what
grew first.

To let one run send it, on `geoffcloud` set a higher limit in GiB, run the copy and take the limit
away. The copy command returns when the run ends. The file is under `/run`, so a reboot removes it
too.

```bash
mkdir -p /run/systemd/system/home-copy-sender.service.d &&
printf '[Service]\nEnvironment=MAX_SEND_GIB=40\n' \
  > /run/systemd/system/home-copy-sender.service.d/one-run-send-limit.conf &&
systemctl daemon-reload &&
systemctl start home-copy-sender.service
rm /run/systemd/system/home-copy-sender.service.d/one-run-send-limit.conf && systemctl daemon-reload
```

Each dataset's send still stops after 3 hours.

## Set an incompatible copy aside

Do this when a run fails for one dataset because:

- `geoffcloud` has no bookmark for the receiver's newest copy. It keeps the newest 60, so this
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
   `bulk/geoffcloud`, so expect room for a second full copy.
4. On `geoffcloud`, run `systemctl start --no-block home-copy-sender.service`. Expect a full send,
   and a new `bulk/geoffcloud/<dataset>` once it ends.

## Restore a dataset

These steps work with `geoffcloud` lost. They restore on the home server, into a scratch dataset,
and leave the copy as it is. Log in to the home server with your own SSH key.

1. From a workstation with vault access, stage the ZFS key in memory on the home server. It is the
   key that [Stage the key](./tank-cloud.md#stage-the-key) sends to `geoffcloud`.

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

   While `geoffcloud` still has its bookmark,
   `zfs get -H -o value guid 'tank/cloud/<dataset>#<snapshot>'` there prints the same value.

5. Mount the scratch dataset read-only, and read your files under `/mnt/home-copy-restore`. A send
   carries no property of the dataset, so set `acltype` to see the files' ACLs.

   ```bash
   mkdir -p /mnt/home-copy-restore &&
   zfs set acltype=posix mountpoint=legacy bulk/restore/<dataset> &&
   mount -t zfs -o ro bulk/restore/<dataset> /mnt/home-copy-restore
   ```

   The nightly impd database copies are the `nightly-<time>` directories of `imp-db-backups`. Pick
   one whose `COPY-INFO` says `integrity ok`, because a failed run can leave a directory with no
   good copy.

6. Remove the scratch dataset and the key. Check the name, because `zfs destroy` can't be undone.

   ```bash
   umount /mnt/home-copy-restore &&
   zfs unload-key bulk/restore/<dataset> &&
   zfs destroy -r bulk/restore/<dataset> &&
   rm /run/home-copy-restore.key
   ```

## Restore one cluster volume

Use this to put one volume of `cluster-volumes` back on a running `geoffcloud`. It replaces what the
volume holds now.

1. Follow steps 1 to 5 of [Restore a dataset](#restore-a-dataset) for `cluster-volumes`. The volumes
   are the folders of `/mnt/home-copy-restore/storage`, each named `pvc-<id>_<namespace>_<claim>`.
   pepys' derived store and Prometheus' history are not there: pepys rebuilds its store from the
   event log, and Prometheus starts a new history.
2. On `geoffcloud`, find the folder that the claim uses now under `/var/lib/rancher/k3s/storage`. A
   claim made again has a new `<id>`.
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
     ssh root@geoffcloud \
       'tar -C /var/lib/rancher/k3s/storage/<folder> --acls --xattrs --xattrs-include="*" --numeric-owner -xpf -'
   ```

6. Start the workload again with the number of replicas it had, and check that it serves its data.

   ```bash
   k3s kubectl -n <namespace> scale <kind>/<name> --replicas=<count>
   ```

7. Remove the scratch dataset and the key, as step 6 of [Restore a dataset](#restore-a-dataset)
   says. Once you no longer need the old folder, remove `/var/lib/rancher/before-restore-<folder>`.
