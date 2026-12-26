# Operate nixie

Use the v1 commands and restore Job below only with the v1 revision. Both versions use the Secret
name `nixie-backup` for different repositories.

## Recover v2

1. Get the owner's approval for the restore point and outage. Stop writes and scheduled backups and
   wait for active Jobs to finish. Keep the retained v1 claim and repositories untouched.
2. Follow the
   [v2 backup and restore runbook](https://github.com/zgeoff/nixie/blob/v0.185.0/docs/runbooks/backup-and-restore.md)
   with the matching v2 root key and the v2 data and key repositories. Rehearse on separate storage
   before replacing the v2 store. Never run `deploy/nixie/restore-job.yaml` against v2.
3. The restored store starts held. Check the restore point, files and pending work before resuming.

## Roll back to v1

1. Stop v2 writes and backups. Record any changes since import. Returning to the original v1 claim
   leaves those changes on the v2 claim.
2. Preview and reapply the stopped v1 revision. Confirm both workloads have zero replicas, backups
   are suspended and no backup Job is running. Without printing credentials, check that the v1
   restore ConfigMaps are back and the backup Secret points to the v1 repositories.
3. Prefer the retained v1 claim. If it needs recovery, follow
   [Restore from a backup](#restore-from-a-backup) from the stopped v1 checkout. Resume through the
   pinned v1 revision only after verification.

## Operate v1

Stage broker grants before you deploy a model profile. Publish and verify a backup before you merge
a release with database migrations or replace the StatefulSet. Rehearse the restore on a scratch
claim before you replace live data. See
[Nixie records and keys](../architecture/data/backup-and-recovery.md#nixie-records-and-keys) for the
backup and restore design.

## Set up the commands

1. Turn off tracing in Bash and run these helpers from the cloud checkout. Pass credential values
   through stdin or the environment because SSH logs remote command lines. After deploy, expect
   `nixie_kube get namespace nixie` to find the namespace. Once impd is available, expect
   `host_imp tokens list < /dev/null` to list the broker tokens.

   ```bash
   nixie_kube() { ssh root@geoffcloud-ovh k3s kubectl -n nixie "$@"; }
   host_imp() { ssh root@geoffcloud-ovh podman exec -i imp-host impz "$@"; }
   ```

## Add nixie's model secrets to impd

1. If the profile's broker secret or gateway route is missing, the rollout can fail. Use the target
   release's `buildHostHeldName` in nixie to derive the secret name from the profile ID, auth header
   and upstream hostname. Use `nixie-model-credential` in the `cloud-deploy` vault for Anthropic and
   `nixie-openrouter-credential` in the `cloud` vault for OpenRouter. For a plan route, stage its
   [gateway route key](model-gateway.md#add-the-chatgpt-plan-route) first. For a bearer credential,
   use the profile hostname and the rendered `spendStop.modelURL`.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://<vault>/<item>/credential' |
       host_imp secrets add '<secret_name>' --kind static --hosts '<profile_host>' \
         --header authorization --scheme bearer --upstream '<gateway_model_url>'
   )
   ```

   Run `host_imp secrets list < /dev/null` and expect to see the name, host and upstream. See
   [Model spend](../architecture/compute/model-spend.md).

2. Keep existing secret names in `grantable` in `infra/impd/build-impd-token-specs.ts` because
   removing them can break running sandboxes. For an existing token, land and apply the grant
   changes separately before deploying the profile. Check `host_imp tokens list < /dev/null` for the
   old and new names under `nixie`. If the grant update fails, keep the profile out of production
   and check the secret names and bindings before retrying. For a first deploy,
   [mint the token](#mint-nixies-impd-token) once all its secrets exist.

## Change a secret

1. Keep the original deployment key for every backup you need to restore because replacing the key
   can break record recovery. To stage a broker or gateway credential, pipe the value from 1Password
   into SOPS with `pipefail` set in Bash. Run from `deploy/nixie` with recovery access and use the
   SOPS version from the target nixie image.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://<vault>/<item>/<field>' |
       jq -Rse 'select(length > 0)' |
       sops set --value-stdin secrets.sops.yaml '["<key>"]'
   )
   ```

   Use the full path for a nested key. Expect SOPS to save the encrypted value. Verify decryption
   with the recovery age identity without keeping the plaintext.

## Mint nixie's impd token

1. If you mint a token and SOPS fails to save it, you can lose access to its value. Confirm that
   every secret in `grantable` exists and that the token name `nixie` is available. Mint with the
   scope, imp pattern and image prefix from `infra/impd/build-impd-token-specs.ts`. Set `pipefail`
   in Bash and pipe the value directly into `sops set --value-stdin` at `["impd_token"]` in
   `deploy/nixie/secrets.sops.yaml`. Expect SOPS to save the encrypted token. If minting succeeds
   and SOPS fails, identify the token you created and get approval to revoke it before retrying.
2. Check that impd lists every intended grant because a missing grant can cause the rollout to fail.
   Verify that the encrypted file opens with the recovery age identity without printing any values.
   Proceed with the apply only if both checks pass.

## Deploy or upgrade

1. If a bump has migrations or you cannot rule them out,
   [hold the bump](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks) and
   [publish and verify a fresh backup](#back-up-now). You cannot undo a database migration with a
   git revert. Record the data snapshot ID and publication number before releasing the hold.
2. Before merging a profile change, verify the broker grants, and put the profile's gateway route in
   the same PR, as [Add a model profile](model-gateway.md#add-a-model-profile) says. The `Main` run
   switches the host to add the route first, and then applies the profile, so the profile never goes
   live without its route. Once the change merges, read its
   [production apply run](prod-apply.md#read-a-run). Expect the intended release to pass
   [the deploy checks](#check-a-deploy).

## Check a deploy

Before the verification token expires, run `bun run ops:store-nixie-verify-kubeconfig` with
`kubectl`, Kubernetes API access, read access to `cloud`, and read and write access to `nixie`.
Check for a new `nixie-prod-kubeconfig` in `nixie`. The command prints when the requested 90-day
token expires.

1. If the deploy check fails, read the doctor result in the release job before you retry. The check
   can fail after the `deployed/prod` tag moves. [Load the helpers](#set-up-the-commands) and run
   `nixie_kube exec nixie-0 -c nixie -- nixie health`. Expect all dependencies to be ready.

## Failures

1. If the sandbox image Job fails, some of the release's images can remain in impd. Read the Job log
   in the apply run. When the Job runs out of time, Kubernetes deletes its pod, and the apply prints
   the log it streamed from the pod. Find the image impd was adding in the `adding` line that has no
   `added` line after it. If the log has no `adding` line, the Job stopped before its first add. If
   the host's CPU was saturated, put the imps that use it to sleep before you retry the apply. If
   the Job ran out of memory, read [guest memory](../architecture/compute/guest-memory.md) before
   you free any. Fix the cause the log reports, then retry the apply. On the retry, expect the image
   Job to complete before the workload rolls.

## Back up now

1. You lose an unpublished set if you lose the live claim. Run
   `nixie_kube exec nixie-0 -c nixie -- nixie stage-backup` and record the sequence. If a set is
   waiting for publication, publish it in step 2. Wait for nixie to process the receipt, then stage
   a fresh set.
2. Run the backup CronJob once after any active Job finishes. If another Job holds the lock, your
   Job can complete without publishing your set.

   ```bash
   job=nixie-backup-manual-$(date +%s)
   nixie_kube create job --from=cronjob/nixie-backup "$job"
   ```

   Expect the Job to complete and log `backup.set_published` for your sequence. If another Job holds
   the lock, check that Job's log. If a forget withdrew your set, verify that the replacement was
   published. If publication failed, fix the cause and stage a fresh set. A new Job skips sets with
   a receipt.

3. A sequence can repeat after a restore. [List both repositories](#read-the-backup-repositories).
   Verify that the only key snapshot and its matching data snapshot have your `set-<sequence>` and
   the same `publish-<number>`. Record both snapshot IDs. If the pair is missing or ambiguous,
   resolve the backup failure before proceeding.

## Read the backup repositories

1. From the applied checkout, use the pinned backup image. Use a separate `cloud-deploy` vault item
   for each repository's password. Expect both listings to return snapshot IDs and tags.

   ```bash
   nixie_restic() {
     local repo="$1" item image
     shift
     case "$repo" in
       nixie) item=nixie-restic ;;
       nixie-keys) item=nixie-key-restic ;;
       *) return 2 ;;
     esac
     image=$(bun -e 'console.log(Bun.YAML.parse(await Bun.file("infra/Pulumi.prod.yaml").text()).config["geoff-cloud:nixie"].backupImage)') || return
     RESTIC_PASSWORD="op://cloud-deploy/$item/password" \
       AWS_ACCESS_KEY_ID=op://cloud-deploy/r2-nixie-backup/access-key-id \
       AWS_SECRET_ACCESS_KEY=op://cloud-deploy/r2-nixie-backup/secret-access-key \
       NIXIE_R2_ENDPOINT=op://cloud-deploy/r2-nixie-backup/endpoint \
       NIXIE_R2_BUCKET=op://cloud-deploy/r2-nixie-backup/bucket \
       op run -- sh -c '
         export RESTIC_REPOSITORY="s3:$NIXIE_R2_ENDPOINT/$NIXIE_R2_BUCKET/$1"
         image="$2"
         shift 2
         exec docker run --rm -e RESTIC_REPOSITORY -e RESTIC_PASSWORD \
           -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION=auto \
           --entrypoint restic "$image" --no-cache "$@"
       ' sh "$repo" "$image" "$@"
   }
   nixie_restic nixie snapshots
   nixie_restic nixie-keys snapshots
   ```

## Replace nixie's StatefulSet

1. Replacing the StatefulSet takes nixie offline. Agree on the maintenance window with the owner.
   Check that the [preview](prod-apply.md#preview-a-change-before-merging) keeps the claim
   `data-nixie-0` and its volume. [Publish and verify a backup](#back-up-now). Record the claim UID
   and bound volume. Expect storage class `local-path-retain` and volume reclaim policy `Retain`.
2. Keep the claim in place because deleting it can leave the next pod on an empty volume. Merge the
   change in the maintenance window, because the release applies the replacement with no hold. If
   the apply stops after removing the StatefulSet, keep the claim, fix the failure and
   [apply the revision by hand](prod-apply.md#apply-by-hand). Expect the replacement pod to use the
   same claim UID and volume. Confirm both databases are present before you
   [check the deploy](#check-a-deploy).

## Restore from a backup

Use this Job only after [rolling back to stopped v1](#roll-back-to-v1), even for a test restore.
Never supply v2 repositories or the v2 root key to the v1 Job.

1. When you restore a backup, you replace records and device sessions with an earlier state. If you
   need the current state, [publish and verify a backup](#back-up-now) before choosing the restore
   point. [List both repositories](#read-the-backup-repositories). Expect a matching pair for the
   default restore. For older records, choose a tagged data snapshot no newer than the newest key
   snapshot. Keep the newest keys to preserve later forgets. If both sets have publication tags, use
   those tags to compare their order.
2. Confirm the running deployment uses the original `deployment_key` because a different key can
   leave restored records unreadable. Keep both values out of the output. On a rebuilt host, use
   `nixie-age-recovery` from the `cloud` vault to recover the key from the corresponding SOPS
   secrets. Set the matching key in the deployment Secret before the restored pod starts.
3. Restoring can overwrite any writes made after the chosen snapshot. Get the owner's approval for
   the restore point and the outage. Keep production applies out of the maintenance window. Scale
   the StatefulSet to zero and suspend the backup CronJob `nixie-backup`. Expect `nixie-0` to be
   gone and all scheduled and manual backup Jobs to have finished before you proceed.
4. If the Job fails while replacing the databases, they can end up out of sync. From the applied
   revision, create the Job from `deploy/nixie/restore-job.yaml` with the stopped StatefulSet's
   nixie image in place of `NIXIE_IMAGE`. For older records, set `SNAPSHOT` in the rendered
   manifest. Check that the rendered Job mounts `data-nixie-0` before submitting it. Expect a
   completed Job and `nixie restored nixie.db and keys.db from /tmp/nixie-backup` in its `restore`
   log. If the Job fails, keep nixie scaled to zero and backups suspended. Read the `fetch` or
   `restore` log for the failed container. Fix the cause and run a fresh Job. Require a complete
   restore before starting nixie.
5. Restored tasks can repeat work that happened after the backup. Scale nixie to one replica after
   the restore succeeds. Expect nixie to start paused. Run
   `nixie_kube exec nixie-0 -c nixie -- nixie recovery` and expect a backup time and tasks to
   review. If nixie fails to open the restored data or starts unpaused, scale it to zero and keep
   backups suspended while you diagnose. Check the tasks' later side effects and triggers before
   asking the owner to resume.
6. Resuming can run restored tasks, and the next backup can replace the key snapshot used for the
   restore. With the owner's approval, run `nixie_kube exec nixie-0 -c nixie -- nixie resume`.
   Expect `{"paused":null}` before you unsuspend the backup CronJob. Verify that the CronJob is
   unsuspended and [check the deploy](#check-a-deploy). Record the snapshot IDs, restore time and
   reason.

## Test a restore

Use the applied revision and keep the live nixie running.

1. Create the scratch claim from `deploy/nixie/restore-check-claim.yaml`. The restore Job targets
   the live claim by default. In a rendered copy of `deploy/nixie/restore-job.yaml`, substitute the
   running nixie image and change the claim to `nixie-restore-check`. Confirm the rendered claim
   before submitting the Job. Expect the Job to complete and check its `restore` log for
   confirmation that it restored both databases. If publication removes a selected key snapshot
   during fetch, check the `fetch` log and retry after publication finishes.
2. Copy the live pod's ConfigMap to `nixie-restore-check`. Set `imp.url` in the copy to
   `http://127.0.0.1:1` because startup recovery can remove live sandboxes if the rehearsal reaches
   impd. Read back the stored YAML and parse the URL. Proceed only if the URL equals that value.
3. Use the running nixie image and mounted Secret to fill `NIXIE_IMAGE` and `NIXIE_SECRETS` in
   `deploy/nixie/restore-check-pod.yaml`. The scratch pod needs the original deployment key to open
   the restored data. Confirm that the rendered pod uses `nixie-restore-check` for both the
   ConfigMap and the claim before creating it. Expect `writer.started` and `http.listening` in the
   log and success from `nixie_kube exec nixie-restore-check -- nixie health --live`. Leave restored
   tasks paused.
4. Get the owner's approval to delete the scratch resources you created. Deleting the scratch claim
   deletes its volume. Delete the scratch pod before deleting its ConfigMap, claim and restore Job.
   Expect those resources to be gone.

## Purge a forgotten item from old snapshots

1. Old keys can remain in backups after a forget until publication. Verify `backup.set_staged` after
   the forget and `backup.set_published` for that sequence. If you cannot verify both,
   [publish and verify a fresh backup](#back-up-now). Expect one key snapshot from that publication
   or a later one.
2. Check older data snapshots for copies of `keys.db`. Run
   `nixie_restic nixie snapshots --tag nixie --host nixie`. Inspect snapshots that predate the
   forget or that you cannot date with `nixie_restic nixie ls <snapshot_id>`. Record the IDs of
   snapshots that contain `keys.db`.
3. Get the owner's approval for the exact IDs and pruning because `forget` permanently removes each
   approved restore point. Run the commands while backups and restores are idle. Pass one argument
   per approved snapshot.

   ```bash
   nixie_restic nixie forget '<approved_snapshot_id>' '<approved_snapshot_id>' &&
     nixie_restic nixie prune --max-unused 0
   ```

   Expect both commands to succeed and the IDs to be absent from the next listing. If `forget`
   succeeded and `prune` failed, fix the cause and retry `prune` while backups and restores are
   idle.
