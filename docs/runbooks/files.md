# Maintain the files service

Change upload tokens, enable public downloads, or recover uploads at `files.geoff.cloud`. Rehearse
the chosen snapshot on a scratch claim before restoring production. Get the owner's approval before
publishing the route or stopping the service for a live restore. See
[Uploaded files](../architecture/data/uploaded-files.md) and
[Backup and recovery](../architecture/data/backup-and-recovery.md#cluster-databases-and-uploaded-files).

## Change agent tokens

1. For a new token, store a fresh 32-byte random token as hex in the caller's 1Password vault. Use
   the vault and item named by `CLOUD_FILES_TOKEN_REF` for a session on `geoffcloud`. If you are
   replacing a token, stage the new credential separately so the active reference still resolves to
   the old token. Keep both credentials until you verify the switch. Confirm the caller can read the
   staged credential.
2. Publish only the new token's SHA-256 digest in `geoff-cloud:files.agentTokenDigests` in
   `infra/Pulumi.prod.yaml`. After the [prod apply](./prod-apply.md#read-a-run) and rollout, send
   `GET /api/files/` with the new credential from your own machine. Expect HTTP `200`. An agent
   session on either server can't check a token, because impd replaces the one it sends. If the
   check fails, keep callers on the old token while you check the rollout and digest.
3. Before revoking a token, move every caller that still needs access to a verified token.
   [Replace the copies in impd](#replace-the-copies-in-impd) too, because impd on each server keeps
   one. Then upload a file from an agent session on each server, and expect HTTP `201`. Copy the old
   token to a vault item of its own, for the check after the apply. Then set the item that
   `CLOUD_FILES_TOKEN_REF` names to the new token, because boxxy's sessions can load an older upload
   skill that reads it. Remove the old digest in a PR and keep at least one agent digest. After the
   apply and rollout, expect HTTP `401` with the old token and `200` with a retained token, again
   from your own machine. Keep each vault item until both checks pass. Get the owner's approval
   before deleting the staged item and the copy of the old token.

## Replace the copies in impd

Send the agent token to impd on `geoffcloud-ovh` and on `geoffcloud-home`. Each impd adds it to the
uploads of the agent sessions on its server. Set `<token_reference>` to the token's 1Password
reference, and `<server>` to `geoffcloud-ovh` or `geoffcloud-home`. For `geoffcloud-home`, add
`-i ~/.ssh/zgeoff-agent` after `ssh`. Leave out `--replace` when that impd holds no `files-upload`
yet.

```bash
set -o pipefail
op read --no-newline '<token_reference>' |
  ssh root@<server> podman exec -i imp-host \
    impz secrets add files-upload --kind static --hosts files.geoff.cloud --replace
```

## Rotate the owner token

1. Before changing the vault, follow [Apply by hand](./prod-apply.md#apply-by-hand) through the
   baseline drift check. Expect zero drift and a pause on merges and other applies.
2. Keep applies paused because an apply during rotation can install the wrong token. Set
   `files-owner-token` in `cloud-deploy` to a fresh token. Keep secure access to the old token for
   the check and recovery. If the write fails, keep applies paused until the item holds the token
   you intend.
3. Once the item holds the new token, finish the manual apply from `main`. Expect a replacement
   token Secret, a StatefulSet rollout and zero final drift. If the apply fails, check live state
   and preview again before retrying. To back out, restore the old credential in `cloud-deploy` and
   use the manual apply procedure to reconcile production.
4. After the rollout and before resuming deploys, check `GET /api/files/` with both tokens. Expect
   HTTP `200` with the new one and `401` with the old one.

## Enable the public route

1. Before the first deploy, set the values in `cloud-deploy` for the files owner and backup items
   named in `.env`. Set `image`, `hostname` and `agentTokenDigests` under `geoff-cloud:files` in
   [the production stack](../../infra/Pulumi.prod.yaml).
2. Before making downloads reachable from the internet, get the owner's approval for the route and
   DNS changes in the [preview](./prod-apply.md#preview-a-change-before-merging) before you merge,
   because the release applies them with no hold. Expect `https://files.geoff.cloud/healthz` to
   return `ok` and an unauthenticated `GET /api/files/` to return HTTP `401`.

## Rehearse a restore on a scratch claim

1. A restore writes to the claim named in its manifest. Create a disposable `ReadWriteOnce` claim
   named `files-restore-check` in the `files` namespace. Use `local-path` and size the claim for the
   snapshot. Expect a separate claim in the `files` namespace.
2. Use a temporary copy of `deploy/files/restore-job.yaml` with `claimName` set to
   `files-restore-check`. Use `args: [ls]` to list snapshots if you need to choose one. Set
   `args: [restore]` and pin `SNAPSHOT` to the selected ID. Check the target claim before you submit
   the manifest.

   ```bash
   bun run ops:host -- 'k3s kubectl create -f -' < '<restore_manifest>'
   ```

   Expect the Job to complete and log `integrity_check ok`. Record the snapshot ID and upload count.
   If the Job fails, inspect its logs and repeat on a fresh scratch claim after fixing the cause.

3. Confirm the claim name because deleting the scratch claim discards the rehearsal copy. Delete the
   scratch claim and the rehearsal Job. Check that both resources are gone.

## Restore the live claim

1. A live restore takes the service offline and can discard uploads missing from the selected
   snapshot. Give the owner the rehearsed snapshot ID and the expected data loss. Proceed once the
   owner approves the restore and decides whether to save a pre-restore snapshot.
2. Pause production deploys because a deploy can restart the service during a restore. Suspend the
   `files-backup` CronJob. Scale `statefulset/files` to zero. Wait for `files-0` to disappear and
   for existing backup Jobs to finish. Expect no active workload or backup on the live claim.
3. A manual backup can prune the chosen snapshot. If the owner wants to preserve current uploads,
   create a Job from `cronjob/files-backup` while the service is stopped and the claim is intact.
   Expect the Job to complete. Record the saved snapshot ID from the Job logs. If backup retention
   removed the rehearsed snapshot, get approval for another snapshot and rehearse it before
   restoring.
4. A failed restore can leave the claim partly changed. In a temporary copy of the restore manifest,
   set `claimName` to `data-files-0` and `SNAPSHOT` to the rehearsed ID. Submit it with
   `args: [restore]`. Expect the Job to complete and log `integrity_check ok`. If the Job fails,
   keep the service stopped and backups and deploys paused. Inspect the Job logs. After fixing the
   cause, retry the restore with the same snapshot or get approval to restore the pre-restore
   snapshot.
5. After the restore succeeds, start one replica. Expect a ready rollout and HTTP `200` when you
   download a known unexpired file from the restored snapshot. If that check fails, keep backups and
   deploys paused. Stop the service again before any retry of the restore. Record the snapshot ID
   and download result before resuming backups and deploys.
