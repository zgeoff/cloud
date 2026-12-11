# Operate nixie

Stage broker grants before you deploy a model profile. Publish and verify a backup before you merge
a release with database migrations or replace the StatefulSet. Rehearse on a scratch claim before
you replace live data. See
[Nixie records and keys](../architecture/data/backup-and-recovery.md#nixie-records-and-keys) for the
backup and restore design.

## Set up the commands

1. SSH logs remote command lines. Run these helpers in Bash from the cloud checkout with tracing
   off. Pass credential values through stdin or the environment. Expect
   `nixie_kube get namespace nixie` to find the namespace after deploy and
   `host_imp token ls < /dev/null` to list the broker tokens once impd is available.

   ```bash
   nixie_kube() { ssh root@geoffcloud k3s kubectl -n nixie "$@"; }
   host_imp() { ssh root@geoffcloud podman exec -i imp-host impz "$@"; }
   ```

## Add nixie's model secrets to impd

1. A profile can fail at rollout if its broker secret or gateway route is missing. Use the target
   release's `buildHostHeldName` in nixie to derive the secret name from the profile ID, auth header
   and upstream hostname. In the `cloud` vault, use `nixie-model-credential` for Anthropic and
   `nixie-openrouter-credential` for OpenRouter. For a plan route, stage its
   [gateway route key](model-gateway.md#add-the-chatgpt-plan-route) first. For a bearer credential,
   use the profile hostname and the rendered `spendStop.modelURL`.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://cloud/<item>/credential' |
       host_imp secret add '<secret_name>' --kind static --hosts '<profile_host>' \
         --header authorization --scheme bearer --upstream '<gateway_model_url>'
   )
   ```

   Expect the name, host and upstream in `host_imp secret ls < /dev/null`. See
   [Model spend](../architecture/compute/model-spend.md).

2. Removing existing secret names can break running sandboxes. Keep their names in `grantable` in
   `infra/impd/build-impd-token-specs.ts`. For an existing token, land and apply the grant changes
   separately before deploying the profile. Check `host_imp token ls < /dev/null` for the old and
   new names under `nixie`. If the grant update fails, keep the profile out of production and check
   the secret names and bindings before retrying. For a first deploy,
   [mint the token](#mint-nixies-impd-token) once all its secrets exist.

## Change a secret

1. Replacing the deployment key can break record recovery. Keep the original key for every backup
   you need to restore. To stage a broker or gateway credential, pipe the value from 1Password into
   SOPS with `pipefail` set in Bash. Run from `deploy/nixie` with recovery access and use the SOPS
   version from the target nixie image.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://<vault>/<item>/<field>' |
       jq -Rse 'select(length > 0)' |
       sops set --value-stdin secrets.sops.yaml '["<key>"]'
   )
   ```

   Use the full path for a nested key. Expect SOPS to save the encrypted value. Verify decryption
   with the recovery age identity while discarding the plaintext.

## Mint nixie's impd token

1. A failed write to SOPS can leave a token whose value you cannot retrieve again. Confirm that
   every secret in `grantable` exists and that the token name `nixie` is available. Mint with the
   scope, imp pattern and image prefix from `infra/impd/build-impd-token-specs.ts`. Set `pipefail`
   in Bash and pipe the value directly into `sops set --value-stdin` at `["impd_token"]` in
   `deploy/nixie/secrets.sops.yaml`. Expect SOPS to save the encrypted token. If minting succeeds
   and SOPS fails, identify the token you created and get approval to revoke it before retrying.
2. The rollout can fail if the token lacks a grant. Check that impd lists every intended grant.
   Verify that the encrypted file opens with the recovery age identity without printing any values.
   Expect both checks to pass before applying the workload.

## Deploy or upgrade

1. A git revert cannot undo a database migration. If a bump has migrations, or you cannot establish
   that it has none, [hold the bump](release-check.md#hold-or-reject-a-bump) and
   [publish and verify a fresh backup](#back-up-now). Record the data snapshot ID and publication
   number before releasing the hold.
2. The rollout can start as soon as the bump merges. Before merging a profile change, verify the
   broker grants and the live gateway route. Follow the
   [production apply run](prod-apply.md#read-a-run) once the change merges. Expect the intended
   release to pass [the deploy checks](#check-a-deploy).

## Check a deploy

1. A deploy check can fail after `deployed/prod` moves. Read the production API and doctor results
   before retrying. Run `nixie_kube exec nixie-0 -c nixie -- nixie health` against the running pod
   and expect all dependencies to be ready.

## Failures

1. A failed sandbox image Job can leave some of the release's images in impd. Read the Job log in
   the apply run. For a capacity refusal, check
   [guest memory](../architecture/compute/guest-memory.md) before freeing capacity. Fix the reported
   cause before retrying the held apply. Expect the image Job to complete before the workload rolls.

## Back up now

1. You lose an unpublished set if you lose the live claim. Run
   `nixie_kube exec nixie-0 -c nixie -- nixie stage-backup` and record the sequence. If a set is
   waiting for publication, publish it in step 2. Wait for nixie to process the receipt, then stage
   a fresh set.
2. A Job can complete without publishing your set if another Job holds the lock. Run the backup
   CronJob once after any active Job finishes.

   ```bash
   job=nixie-backup-manual-$(date +%s)
   nixie_kube create job --from=cronjob/nixie-backup "$job"
   ```

   Expect the Job to complete and log `backup.set_published` for your sequence. If another Job holds
   the lock, check its log. If a forget withdrew your set, verify publication of the replacement. If
   publication failed, fix the cause and stage a fresh set. A new Job skips sets with a receipt.

3. A sequence can repeat after a restore. [List both repositories](#read-the-backup-repositories).
   Verify that the sole key snapshot and its data snapshot have your `set-<sequence>` and the same
   `publish-<number>`. Record both snapshot IDs. If the pair is missing or ambiguous, resolve the
   backup failure before proceeding.

## Read the backup repositories

1. From the applied checkout, use the pinned backup image. Use a separate `cloud` vault item for
   each repository's password. Expect both listings to return snapshot IDs and tags.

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
     RESTIC_PASSWORD="op://cloud/$item/password" \
       AWS_ACCESS_KEY_ID=op://cloud/r2-nixie-backup/access-key-id \
       AWS_SECRET_ACCESS_KEY=op://cloud/r2-nixie-backup/secret-access-key \
       NIXIE_R2_ENDPOINT=op://cloud/r2-nixie-backup/endpoint \
       NIXIE_R2_BUCKET=op://cloud/r2-nixie-backup/bucket \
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
   Check that the [held plan](prod-apply.md#answer-a-held-run) keeps the claim `data-nixie-0` and
   its volume. [Publish and verify a backup](#back-up-now). Record the claim UID and bound volume.
   Expect storage class `local-path-retain` and volume reclaim policy `Retain`.
2. Deleting the claim can leave the next pod on an empty volume. Apply the held revision in the
   maintenance window with the claim in place. If the apply stops after removing the StatefulSet,
   keep the claim, fix the failure and retry the held revision. Expect the replacement pod to use
   the same claim UID and volume. Confirm both databases are present before you
   [check the deploy](#check-a-deploy).

## Restore from a backup

1. A restore replaces records and device sessions with an earlier state. If you need the current
   state, [publish and verify a backup](#back-up-now) before choosing the restore point.
   [List both repositories](#read-the-backup-repositories). Expect a matching pair for the default
   restore. For older records, choose a tagged data snapshot no newer than the newest key snapshot.
   Keep the newest keys to preserve later forgets. If both sets have publication tags, use those
   tags to compare their order.
2. A different `deployment_key` can leave restored records unreadable. Confirm the running
   deployment uses the original key without printing either value. On a rebuilt host, use
   `nixie-age-recovery` from the `cloud` vault to recover the key from the corresponding SOPS
   secrets. Set the matching key in the deployment Secret before the restored pod starts.
3. The restore can overwrite any writes after the chosen snapshot. Get the owner's approval for the
   restore point and the outage. Keep production applies out of the maintenance window. Scale the
   StatefulSet to zero and suspend the backup CronJob `nixie-backup`. Expect `nixie-0` to be gone
   and all scheduled and manual backup Jobs to have finished before you proceed.
4. A failed replacement can leave the databases out of step. From the applied revision, create the
   Job from `deploy/nixie/restore-job.yaml` with the stopped StatefulSet's nixie image in place of
   `NIXIE_IMAGE`. For older records, set `SNAPSHOT` in the rendered manifest. Check that the
   rendered Job mounts `data-nixie-0` before submitting it. Expect a completed Job and
   `nixie restored nixie.db and keys.db from /tmp/nixie-backup` in its `restore` log. If the Job
   fails, keep nixie scaled to zero and backups suspended. Read the `fetch` or `restore` log for the
   failed container. Fix the cause and run a fresh Job. Require a complete restore before starting
   nixie.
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

1. The restore Job targets the live claim by default. Create
   `deploy/nixie/restore-check-claim.yaml`. In a rendered copy of `deploy/nixie/restore-job.yaml`,
   substitute the running nixie image and change the claim to `nixie-restore-check`. Confirm the
   rendered claim before submitting the Job. Expect it to complete and its `restore` log to confirm
   both databases. If publication removes a selected key snapshot during fetch, check the `fetch`
   log and retry after publication finishes.
2. Startup recovery can remove live sandboxes if the rehearsal reaches impd. Copy the live pod's
   ConfigMap to `nixie-restore-check`. Set `imp.url` in the copy to `http://127.0.0.1:1`. Read back
   the stored YAML and parse the URL. Proceed only if the URL equals that value.
3. The scratch pod needs the original deployment key to open the restored data. Use the running
   nixie image and mounted Secret to fill `NIXIE_IMAGE` and `NIXIE_SECRETS` in
   `deploy/nixie/restore-check-pod.yaml`. Confirm that the rendered pod uses `nixie-restore-check`
   for both the ConfigMap and the claim before creating it. Expect `writer.started` and
   `http.listening` in the log and success from
   `nixie_kube exec nixie-restore-check -- nixie health --live`. Leave restored tasks paused.
4. Deleting the scratch claim deletes its volume. Get the owner's approval for the scratch resources
   you created. Delete the scratch pod before deleting its ConfigMap, claim and restore Job. Expect
   those resources to be gone.

## Purge a forgotten item from old snapshots

1. Old keys can outlive the forget until publication. Verify `backup.set_staged` after the forget
   and `backup.set_published` for that sequence. If you cannot verify both,
   [publish and verify a fresh backup](#back-up-now). Expect one key snapshot from that publication
   or a later one.
2. Older data snapshots can hold a copy of `keys.db`. Run
   `nixie_restic nixie snapshots --tag nixie --host nixie`. Inspect snapshots that predate the
   forget or that you cannot date with `nixie_restic nixie ls <snapshot_id>`. Record the IDs of
   snapshots that contain `keys.db`.
3. Forgetting permanently removes each approved restore point. Get the owner's approval for the
   exact IDs and pruning. Run the commands while backups and restores are idle. Pass one argument
   per approved snapshot.

   ```bash
   nixie_restic nixie forget '<approved_snapshot_id>' '<approved_snapshot_id>' &&
     nixie_restic nixie prune --max-unused 0
   ```

   Expect both commands to succeed and the IDs to be absent from the next listing. If `forget`
   succeeded and `prune` failed, fix the cause and retry `prune` while backups and restores are
   idle.
