# Back up and restore the host state

A nightly backup at 03:30 Melbourne time copies the host state that no other backup covers to
Cloudflare R2: the databases of the atc daemon, Pepys's sign-in server and Grafana, and the model
gateway's JSON files. Use this runbook to run a backup now, find why one is missing, or restore from
one. The backup leaves out the files in `/var/lib/tank-cloud/host-secrets`, so keep those in
1Password. See [Host state](../architecture/data/backup-and-recovery.md#host-state) for how the
backup works, and the rest of that doc for the data that other backups hold, such as imps.

## Keep the repository's secrets

The unit reads three root-only files in `/var/lib/tank-cloud/host-secrets/host-state-backup`, and
skips its run until all three exist.

| File         | Holds                                                                                 |
| ------------ | ------------------------------------------------------------------------------------- |
| `repository` | the restic repository, the path `host/geoffcloud` of the `geoff-cloud-backups` bucket |
| `password`   | the repository's own password                                                         |
| `env`        | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_DEFAULT_REGION`                 |

Find the password in the `cloud-deploy` vault, as `host-state-restic`, and the R2 key in the `cloud`
vault, as `r2-backups`. If you lose the host, you lose its copies, and you can't open the repository
without the password.

## Run a backup now

1. Start the unit. The command returns when the run ends.

   ```bash
   bun run ops:host -- 'systemctl start restic-backups-host-state' < /dev/null
   ```

2. Check that the run wasn't skipped, because a skipped start also succeeds.

   ```bash
   bun run ops:host -- 'systemctl show -P ConditionResult restic-backups-host-state' < /dev/null
   ```

   Expect `yes`. On `no`, stage the [missing secret file](#keep-the-repositorys-secrets).

## Find why a backup is missing

1. Read the last run.

   ```bash
   bun run ops:host -- 'journalctl -u restic-backups-host-state -n 100 --no-pager' < /dev/null
   ```

   Look for a line that starts `host-state-backup:` to find the source that failed. The whole run
   fails on one missing source, so no other source was backed up either. With no such line, look for
   an error from restic, such as a refused key.

2. If two folders match one volume pattern, an old claim left its folder behind. Check which folder
   the live claim uses with `k3s kubectl get pv`, then move the other folder aside with the owner's
   approval.
3. If the journal shows no run, check the three secret files, the timer and the `tank/cloud` mounts.
4. If the last run succeeded less than 36 hours ago, Prometheus has lost the metric. Check that
   `host_state_backup.prom` is in `/var/lib/node-exporter/textfile` on the host, and that Prometheus
   scrapes node-exporter, on its Targets page. A new run doesn't mend a broken scrape.
5. [Run a backup now](#run-a-backup-now). The alert clears once a run succeeds.

## List snapshots

```bash
bun run ops:host -- 'restic-host-state snapshots' < /dev/null
```

The host keeps 7 daily and 4 weekly snapshots.

## Restore a database

A restore drops what the service wrote after the snapshot, so get the owner's approval first. For
`pepys-auth`, get approval for step 6 too, because it takes the shared tunnel's public routes down.
Run these commands in a root shell on the host, from `ssh root@geoffcloud-ovh`.

Merge nothing until the restore is done, and wait for any `Main` or `Host` run to finish, because a
deploy can start a service that you stopped.

1. Restore the snapshot into memory. `<snapshot>` is an ID from the list, or `latest`.

   ```bash
   mkdir -m 0700 /run/host-state-restore &&
     restic-host-state restore <snapshot> --target /run/host-state-restore
   ```

   If `mkdir` says the folder exists, an earlier restore left its files there, and they would mix
   with this snapshot's. Remove the folder with `rm -rf /run/host-state-restore`, and run the
   command again.

   Expect a folder per source under `/run/host-state-restore/run/restic-backups-host-state/state`.

2. Stop the backup timer, because a backup that has the database open during the restore can write
   the old data back into it. Wait until the second command stops printing `activating`.

   ```bash
   systemctl stop restic-backups-host-state.timer
   systemctl is-active restic-backups-host-state.service
   ```

   Then stop the service that owns the database. Before you stop the model gateway, note how many
   replicas nixie has, with `k3s kubectl -n nixie get statefulset/nixie`. If it has any, wait until
   nixie is idle, then scale it to zero with
   `k3s kubectl -n nixie scale statefulset/nixie --replicas=0`, so no model call runs against the
   restored spend totals.

   | Folder          | Live file                                                                                    | Stop                                                                                   |
   | --------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
   | `atc`           | `/var/lib/atc-daemon/.local/state/atc/atc.db`                                                | `systemctl stop atc-daemon`                                                            |
   | `pepys-auth`    | `mcp-auth.db` in `/var/lib/rancher/k3s/storage/*_pepys_pepys-auth`                           | `k3s kubectl -n pepys scale statefulset/pepys-host --replicas=0`                       |
   | `grafana`       | `grafana.db` in `/var/lib/rancher/k3s/storage/*_observability_kube-prometheus-stack-grafana` | `k3s kubectl -n observability scale deploy/kube-prometheus-stack-grafana --replicas=0` |
   | `model-gateway` | the `*.json` files in `/var/lib/model-gateway`                                               | `systemctl stop model-gateway`                                                         |

   For a pod, wait until `k3s kubectl -n <namespace> get pods` no longer lists it. If the live file
   doesn't exist, as on a new host, start the service once so it makes the file with its own owner,
   and stop it again.

3. Copy the live file aside, and its `-wal` and `-shm` files where they exist. Run this for each of
   the model gateway's files.

   ```bash
   for file in <live_file> <live_file>-wal <live_file>-shm; do
     [ ! -e "$file" ] || cp -p "$file" "$file.before-restore"
   done
   ```

4. Remove the live file's `-wal` and `-shm` files before you copy the restored database in.
   Otherwise SQLite applies the old `-wal` file to the restored database as soon as the nightly
   backup or the service opens it.

   ```bash
   rm -f <live_file>-wal <live_file>-shm
   ```

5. Copy the restored file over the live one with `cp`, with no `-p` or `-a`. The live file then
   keeps its owner and mode.

   ```bash
   cp /run/host-state-restore/run/restic-backups-host-state/state/<folder>/<file> <live_file>
   ```

   For the model gateway, copy every `*.json` file in its folder.

   A file that `cp` creates belongs to root, and the model gateway can't read it. A replacement host
   has no login file and no `override.json`, so after you copy the gateway's files, give them to its
   user:

   ```bash
   chown model-gateway:model-gateway /var/lib/model-gateway/*.json
   ```

6. A restore brings back every access that was removed since the snapshot. For `pepys-auth`, close
   the public route before you start Pepys, so no revoked client outside the tailnet can call. This
   takes every public route through the shared tunnel down.

   ```bash
   k3s kubectl -n ingress scale deploy/cloudflared --replicas=0
   ```

   Wait until `k3s kubectl -n ingress get pods` lists no `cloudflared` pod. Expect a request to
   `pepys.geoff.cloud` from outside the tailnet to get a Cloudflare error.

7. Start the service again, with `systemctl start` or `--replicas=1`. Expect it to start and to show
   a record you know. Then start the backup timer again with
   `systemctl start restic-backups-host-state.timer`.
8. The tailnet reaches Grafana and Pepys as soon as they start, so remove the old access before you
   do anything else:
   - For `grafana`, delete each service account token that was revoked since the snapshot.
   - For `pepys-auth`, list the access in the `api` container of `pepys-host-0` with
     `pepys-api grants`, `pepys-api clients` and `pepys-api passkeys`. Review each list with the
     owner. Remove what was revoked, and everything the owner can't account for, with
     `pepys-api grants --revoke=<grant_id>`, `pepys-api clients remove <name>` or
     `pepys-api passkeys remove <id>`. Then open the route with
     `k3s kubectl -n ingress scale deploy/cloudflared --replicas=2`.
9. The model gateway's restored totals miss what was spent after the snapshot. With the gateway
   running and nixie still at zero, reconcile them against provider usage by following step 2 of
   [Clear the `lost` flag](./model-gateway.md#clear-the-lost-flag). If a total is unreliable, keep
   nixie at zero and take the spending decision to the owner. Check the active limits, and get the
   owner's approval to reapply any override they need. Then scale nixie back to the replicas you
   noted. If it was at zero before the restore, leave it there.

   The gateway's ChatGPT logins can be stale. If nixie's model calls fail once it runs,
   [sign in again](./model-gateway.md#add-the-chatgpt-plan-route).

10. Remove the restored copies with `rm -rf /run/host-state-restore`. Once the owner is happy with
    the restored data, remove the `.before-restore` files too.

## Restore after you lose the host

1. On the replacement host, stop the timer before you stage the secret files, so it doesn't back up
   the fresh, empty state.

   ```bash
   systemctl stop restic-backups-host-state.timer
   ```

2. Stage [the three files](#keep-the-repositorys-secrets) from 1Password. Send each value on stdin.
3. Pick a snapshot from before the loss in [List snapshots](#list-snapshots).
4. [Restore each database](#restore-a-database) you need, and the model gateway's files.
5. Start the timer again.

   ```bash
   systemctl start restic-backups-host-state.timer
   ```
