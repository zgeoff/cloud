# Maintain the files service

Manage upload tokens, deploy changes, and recover uploads at `files.geoff.cloud`.
Use a token to upload. Use the owner token to give a file no expiry. Anyone with the download URL can fetch an unexpired file.
Rehearse the restore on a scratch claim before you restore the live claim. See [Uploaded files](../architecture/data/uploaded-files.md) for access and expiry, and [Backup and recovery](../architecture/data/backup-and-recovery.md#cluster-databases-and-uploaded-files) for what a snapshot can recover.

## Issue an agent token

1. Create an API Credential item named `files-upload-token` in the repo's 1Password vault. For an imp session that uses `CLOUD_FILES_TOKEN_REF`, use the vault named by that reference. Store a token generated from 32 random bytes encoded as hex in the item's `credential` field.
2. Replace `VAULT` with the vault name. Run the command in a shell that can read the item.

   ```bash
   (
     token="$(op read 'op://VAULT/files-upload-token/credential')" || exit
     printf '%s' "$token" | sha256sum | cut -d' ' -f1
   )
   ```

   Expect one SHA-256 digest in hex.
3. Add the digest under a unique name in `geoff-cloud:files.agentTokenDigests` in `infra/Pulumi.prod.yaml`. For a first deploy, include it in the deploy PR. Otherwise, merge the token PR and wait for the [prod apply](./prod-apply.md) to replace the token Secret and roll `files-0`.
4. Check the token with a read request to the files API from the environment where you'll use it. If `CLOUD_FILES_TOKEN_REF` is unset, set it to the item's reference.

   ```bash
   (
     token="$(op read "$CLOUD_FILES_TOKEN_REF")" || exit
     printf 'Authorization: Bearer %s\n' "$token" |
       curl -sS -o /dev/null -w '%{http_code}\n' --header @- https://files.geoff.cloud/api/files
   )
   ```

   Expect HTTP `200`. To check an upload, add `-F file=@shot.png` and remove `-o /dev/null`. Expect a JSON body with the file's `url` and HTTP `201`.

## Revoke an agent token

1. Remove its entry from `geoff-cloud:files.agentTokenDigests` in `infra/Pulumi.prod.yaml`. Keep at least one agent digest in the stack.
2. Merge the PR and wait for the prod apply and rollout. Repeat the API read with the token you removed. Expect HTTP `401`.
3. Remove the revoked token's item from the vault that supplied it.

## Rotate the owner token

1. Run the baseline drift check in [Apply by hand](./workflows.md#apply-by-hand) before changing the vault items. Expect zero changes.
2. Generate a new token from 32 random bytes and encode it as hex. Replace the credential in `files-owner-token` in both `cloud` and `cloud-deploy` with the new token.
3. Finish applying by hand from `main`. In the preview, expect a replacement of the token Secret and an update to the StatefulSet. Expect zero changes in the final drift check.
4. After the rollout, repeat the API read with the new token and expect HTTP `200`. Repeat the read with the old token and expect HTTP `401`.

## Deploy the service for the first time

1. Find the owner token and backup item names in `.env`. Fill in those items in `cloud` and copy them to `cloud-deploy` under the same names.
2. Take the image tag and digest from the `Main` run that published the files image. In a PR, set `geoff-cloud:files` in `infra/Pulumi.prod.yaml` with that image, the hostname, and at least one agent digest.
3. Run `bun run ops:preview`. Expect the files workload, backup job, public route, and DNS record. After merging, follow [Answer a held run](./prod-apply.md#answer-a-held-run) to apply the public route with the owner's approval.
4. [Check the deploy](#check-the-deploy), then verify the token you issued.

## Upgrade the service

1. Follow [The images an apply ships](./prod-apply.md#the-images-an-apply-ships) to pin the image and apply the change in production. Expect an outage while `files-0` restarts.
2. [Check the deploy](#check-the-deploy) after the apply.

## Check the deploy

```bash
ssh root@geoffcloud k3s kubectl -n files rollout status statefulset/files --timeout=300s
curl -fsS https://files.geoff.cloud/healthz
curl -sS -o /dev/null -w '%{http_code}\n' https://files.geoff.cloud/api/files
```

Expect a complete rollout, `ok`, and HTTP `401`.

## Back up now

1. Start a Job from the backup CronJob. Record the Job name from the command output.

   ```bash
   ssh root@geoffcloud k3s kubectl -n files create job --from=cronjob/files-backup "files-backup-manual-$(date +%s)"
   ```

2. Check the Job's logs with `ssh root@geoffcloud k3s kubectl -n files logs -f job/JOB_NAME`. Confirm the Job completes and record the ID from `snapshot <id> saved`.

## Rehearse a restore on a scratch claim

1. Create a scratch claim. Kubernetes can remove the claim and its volume after the rehearsal.

   ```bash
   ssh root@geoffcloud k3s kubectl -n files create -f - <<'EOF'
   apiVersion: v1
   kind: PersistentVolumeClaim
   metadata:
     name: files-restore-check
   spec:
     accessModes: [ReadWriteOnce]
     storageClassName: local-path
     resources:
       requests:
         storage: 20Gi
   EOF
   ```

2. Copy `deploy/files/restore-job.yaml` to a temporary file. Keep `SNAPSHOT` set to `latest`. Set `claimName` to `files-restore-check` and check that value before submitting the copy.

   ```bash
   ssh root@geoffcloud k3s kubectl create -f - < /path/to/scratch-restore.yaml
   ```

   Expect the name of a new Job in the `files` namespace.
3. Follow the restore Job's logs with `ssh root@geoffcloud k3s kubectl -n files logs -f job/JOB_NAME`. Confirm the Job completes and reports `integrity_check ok`. Record the snapshot ID, upload count, and number of files removed. The restore can remove files uploaded during the backup if the snapshot contains their bytes but has no row for them.
4. Deleting the scratch claim discards the rehearsal copy. Delete the rehearsal Job and scratch claim.

   ```bash
   ssh root@geoffcloud k3s kubectl -n files delete job/JOB_NAME pvc/files-restore-check
   ```

## Restore the live claim

Get the owner's approval before stopping the service because a live restore discards uploads absent from the restored metadata. If you need to preserve current uploads, [back up now](#back-up-now) and record that snapshot ID before restoring.

1. Pick a snapshot before taking the service offline. To list snapshots, set `args: [ls]` in a temporary copy of `deploy/files/restore-job.yaml`. Create the Job from that copy and read its logs. Record the selected snapshot ID.
2. Pause deploys and stop the service. Wait until Kubernetes deletes `files-0` before you submit the restore.

   ```bash
   ssh root@geoffcloud k3s kubectl -n files scale statefulset/files --replicas=0
   ssh root@geoffcloud k3s kubectl -n files wait --for=delete pod/files-0 --timeout=120s
   ```

3. In the temporary manifest, set `args: [restore]` and set `SNAPSHOT` to the selected ID. Check that `claimName` is `data-files-0`. Wait for any backup Job on the live claim to finish before you create the restore Job. Check that the restore Job completes and logs `integrity_check ok`. If the restore Job fails, keep the service stopped.
4. Start the service and wait for the rollout. Request a restored file that never expires or hasn't expired yet.

   ```bash
   ssh root@geoffcloud k3s kubectl -n files scale statefulset/files --replicas=1
   ssh root@geoffcloud k3s kubectl -n files rollout status statefulset/files --timeout=300s
   curl -sS -o /dev/null -w '%{http_code}\n' 'https://files.geoff.cloud/FILE_ID/FILENAME'
   ```

   Expect HTTP `200`. Record the restored snapshot and the download result, then resume deploys.
