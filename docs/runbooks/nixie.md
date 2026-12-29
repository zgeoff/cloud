# Operate Nixie

Use this checkout only for an installation that already runs v2. Pulumi checks the UID of
`nixie-data` against `NIXIE_IMPORTED_CLAIM_UID` before rollout. If the claim is missing or the UID
differs, stop and find out which volume holds the imported store. Never substitute an empty claim.

## Back up now

The `nixie-store-backup` CronJob backs nixie up every night to the restic repository `nixie-store`
in nixie's R2 bucket. An apply that [changes nixie's image](#deploy-or-upgrade) runs it too. To run
it now, [load the helpers](#set-up-the-commands) and start a job from it.

First check with `nixie_kube get jobs` that no other backup runs, because each one starts by
deleting `/data/outgoing`.

```bash
job="nixie-store-backup-manual-$(date +%s)"
nixie_kube create job --from=cronjob/nixie-store-backup "$job"
nixie_kube wait --for=condition=Complete --timeout=30m "job/$job"
nixie_kube logs "job/$job" --all-containers
```

Expect the log to hold `backed up /data/nixie.db into /data/outgoing/nixie` and
`snapshot <id> saved`. When `wait` times out, read the log for the cause:

- When the copy failed because nixie is stopped, start nixie and run the job again. The job asks the
  running nixie for the copy.
- When the upload failed, run the job again. It deletes the copy that the failed run left in
  `/data/outgoing`.

`CronJobStale` fires when no run has succeeded for a day and a half.

## Test a backup on scratch storage

Restore the newest backup into a pod of its own. The live nixie keeps running, and the pod never
mounts the live claim.

1. [Load the helpers](#set-up-the-commands). With `jq` on your machine, set what the pod needs.

   ```bash
   snapshot=latest
   data='emptyDir: {}'
   fetch="[restic, restore, $snapshot, --host, nixie, --target, /restore/nixie]"
   nixie="$(nixie_kube get statefulset nixie -o json)"
   nixie_image="$(jq -r '.spec.template.spec.containers[0].image' <<< "$nixie")"
   root_key="$(jq -r '.spec.template.spec.volumes[] | select(.name == "secrets").secret.secretName' <<< "$nixie")"
   restic_image="$(nixie_kube get cronjob nixie-store-backup -o json |
     jq -r '.spec.jobTemplate.spec.template.spec.containers[0].image')"
   ```

2. Create the pod, which fetches the backup before it starts. For an older one, first run step 1
   again with its snapshot ID in place of `latest`.

   ```bash
   nixie_kube create -f - << EOF
   apiVersion: v1
   kind: Pod
   metadata: { name: nixie-restore, namespace: nixie }
   spec:
     restartPolicy: Never
     automountServiceAccountToken: false
     enableServiceLinks: false
     imagePullSecrets: [{ name: ghcr-pull }]
     securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 }
     initContainers:
       - name: fetch
         image: $restic_image
         command: $fetch
         env: [{ name: HOME, value: /tmp }]
         envFrom: [{ secretRef: { name: nixie-store-backup } }]
         volumeMounts:
           - { name: restore, mountPath: /restore }
           - { name: tmp, mountPath: /tmp }
         securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: [ALL] } }
     containers:
       - name: restore
         image: $nixie_image
         command: [sleep, infinity]
         env: [{ name: NIXIE_FILES_DIR, value: /data/files }]
         volumeMounts:
           - { name: data, mountPath: /data }
           - { name: root-key, mountPath: /run/secrets, readOnly: true }
           - { name: restore, mountPath: /restore }
           - { name: tmp, mountPath: /tmp }
         securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: [ALL] } }
     volumes:
       - { name: data, $data }
       - name: root-key
         secret:
           secretName: $root_key
           items: [{ key: nixie-root-key, path: nixie-root-key }]
       - { name: restore, emptyDir: {} }
       - { name: tmp, emptyDir: {} }
   EOF
   nixie_kube wait --for=condition=Ready pod/nixie-restore --timeout=15m
   nixie_kube logs nixie-restore -c fetch
   ```

   Expect the log to name the snapshot and its time. Stop if the time isn't the one you want. Keep
   the ID, because a recovery needs it.

3. Restore the backup into the pod's own empty `/data`.

   ```bash
   nixie_kube exec nixie-restore -c restore -- nixie restore --from /restore/nixie --yes
   ```

   Expect a last line that starts with `restored /data/nixie.db from /restore/nixie`.

4. Start nixie on the restored store for two minutes. It has no model, no impd and no port, and it
   starts held, so it does no work.

   ```bash
   nixie_kube exec nixie-restore -c restore -- timeout 120 nixie start
   ```

   Expect a log line with `"event":"nixie.running"`, then exit code 124 when the time is up.

5. Delete the pod, which holds a full copy of the store and its keys.

   ```bash
   nixie_kube delete pod nixie-restore
   ```

## Recover v2

You lose everything nixie wrote after the backup, and items the owner forgot since then come back.

1. Get the owner's approval for the restore point and the outage.
   [Test the backup](#test-a-backup-on-scratch-storage). Keep the retained v1 claim and repositories
   untouched.
2. Pause automatic releases with the owner, so no apply starts nixie halfway. Stop the backups, then
   nixie.

   ```bash
   nixie_kube patch cronjob nixie-store-backup -p "'{\"spec\":{\"suspend\":true}}'"
   nixie_kube scale statefulset nixie --replicas=0
   nixie_kube wait --for=delete pod/nixie-0 --timeout=90s
   nixie_kube get jobs
   ```

   Wait until no backup job is running.

3. Do steps 1 and 2 of [the test](#test-a-backup-on-scratch-storage), with these two values in step
   1. Use the snapshot you tested, because `latest` may have moved on, and the live claim.

   ```bash
   snapshot=<snapshot_id>
   data='persistentVolumeClaim: { claimName: nixie-data }'
   ```

4. Preview the restore, and read each warning.

   ```bash
   nixie_kube exec nixie-restore -c restore -- nixie restore --from /restore/nixie
   ```

   Expect `refused unconfirmed:` and exit code 2. Nothing has changed yet.

5. This step replaces the live store. Run the command again with `--yes`. Expect a last line that
   starts with `restored /data/nixie.db from /restore/nixie`.
6. Delete the pod, then start nixie.

   ```bash
   nixie_kube delete pod nixie-restore &&
     nixie_kube scale statefulset nixie --replicas=1
   ```

7. nixie starts held, with every device signed out. Check the restore point, the files and the
   pending work with the owner before you resume it. Then set `suspend` back to `false` on
   `nixie-store-backup`, and let releases run again.

## Restore from the old repositories

The backups in `nixie-v2` and `nixie-v2-keys` come from nixie's own backup job, which nixie dropped
in 0.195.0. Only the image of that job can pair the data in one with the keys in the other. Never
delete either repository, or the vault items that the commands below read.

1. In Bash, on a machine with Docker and vault access, define the old program. It only reads the
   repositories.

   ```bash
   old_nixie_backup() (
     image=ghcr.io/zgeoff/nixie-backup:0.194.2@sha256:117c0b39333708e08ad694a9de36bd9bf52d493854a13e918f87f51309830fa0
     storage="s3:$(op read op://cloud-deploy/r2-nixie-backup/endpoint)/$(op read op://cloud-deploy/r2-nixie-backup/bucket)"
     export NIXIE_BACKUP_DATA_REPOSITORY="$storage/nixie-v2"
     export NIXIE_BACKUP_KEY_REPOSITORY="$storage/nixie-v2-keys"
     export NIXIE_BACKUP_DATA_PASSWORD=op://cloud-deploy/nixie-v2-restic/credential
     export NIXIE_BACKUP_KEY_PASSWORD=op://cloud-deploy/nixie-v2-key-restic/credential
     export AWS_ACCESS_KEY_ID=op://cloud-deploy/r2-nixie-backup/access-key-id
     export AWS_SECRET_ACCESS_KEY=op://cloud-deploy/r2-nixie-backup/secret-access-key
     export AWS_DEFAULT_REGION=auto
     op run -- docker run --rm --user "$(id -u):$(id -g)" --tmpfs /tmp -v "$PWD:/old" \
       -e NIXIE_BACKUP_DATA_REPOSITORY -e NIXIE_BACKUP_DATA_PASSWORD \
       -e NIXIE_BACKUP_KEY_REPOSITORY -e NIXIE_BACKUP_KEY_PASSWORD \
       -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION "$image" "$@"
   )
   ```

2. List the backups, and copy the `snapshotID` you want from a line whose `repository` is `data`.

   ```bash
   old_nixie_backup snapshots
   ```

3. In a new folder that only you can open, fetch it. Unlike a backup in `nixie-store`, it comes with
   the newest keys, so an item that the owner forgot before nixie copied those keys stays forgotten.
   An item that the owner forgot after the newest keys were copied comes back.

   ```bash
   old_nixie_backup fetch --to /old/nixie --data-snapshot <snapshot_id>
   ```

   Expect a log line with `"event":"backup.fetched"`.

4. Create the pod of [the test](#test-a-backup-on-scratch-storage) or of [Recover v2](#recover-v2),
   with this value in step 1, so it fetches nothing itself. Then copy the backup in.

   ```bash
   fetch='["true"]'
   ```

   ```bash
   tar -cf - nixie | nixie_kube exec -i nixie-restore -c restore -- tar -xf - -C /restore
   ```

5. Go on with the restore step of that procedure. Delete your folder at the end, because it holds
   the keys beside the data.

## Roll back to v1

1. Get the owner's approval for the outage and the loss of access to changes since import.
   Coordinate a pause in automatic releases, automatic merges and all OVH host switches. Wait for
   pending `Main` runs and the prod lease to clear. Allow only the reviewed recovery merges and
   manual applies until v2 is restored. If you cannot confirm that a merge will leave automation
   paused, stop before merging. A v1 health report fails the v2 switch checks. If checks fail before
   and after activation, the host can keep the new generation without advancing `deployed/host`.
2. Stop v2 writes and scheduled backups. Wait for active Jobs to finish. Keep `nixie-data`, the v2
   root key and all three v2 repositories intact: `nixie-store`, `nixie-v2` and `nixie-v2-keys`.
   Prepare a forward commit on current `main` with the Nixie deployment, configuration, pins and
   restore files from the
   [stopped v1 revision](https://github.com/zgeoff/cloud/tree/cbeccf4ee8d9d20353c1d5ac4ba0b6f03e1eba98).
   Keep current production guards and unrelated resources. Never apply or tag the historical
   checkout.
3. For each recovery commit, [preview the PR](./prod-apply.md#preview-a-change-before-merging) and
   get the owner's review. If a guard rejects the plan, stop. Stop if the plan would delete or
   replace either claim, a backup store or recovery credentials. After the controlled merge, follow
   [Apply by hand](./prod-apply.md#apply-by-hand) from the merged revision. Confirm the revision
   contains `deployed/prod`, record baseline drift and review the refreshed diff. With automation
   still paused, run the plan guard from the same checkout. Keep the preview digest private.

   ```bash
   (
     umask 077
     digest="$(mktemp)" || exit 1
     trap 'rm -f "$digest"' EXIT
     bun run ops:preview -- --refresh --json > "$digest" &&
       bun run ci:check-prod-plan "$digest"
   )
   ```

   Stop before applying unless the preview succeeds and the guard prints `apply:` and exits 0. A
   hold (exit 3), an error or an unavailable check blocks the rollback. The guard covers only
   [certain resources](../architecture/deployment/pulumi-applies.md#the-plan-guard). `ops:up` does
   not run it. If the revision, inputs or state change, repeat the review and guard. Otherwise run
   `bun run ops:up -- --yes --refresh`. Record zero final drift, then
   [advance the tag](./prod-apply.md#advance-deployedprod) to that applied commit. If any step
   fails, leave the tag unchanged and keep automation paused.

4. Verify both v1 workloads have zero replicas, backups are suspended and no backup Job is running.
   Prefer the retained `data-nixie-0` claim. v1 uses the Secret name `nixie-backup`. Verify the v1
   restore ConfigMaps and repository destinations without printing credentials. If needed, use the
   [pinned restore procedure](https://github.com/zgeoff/cloud/blob/cbeccf4ee8d9d20353c1d5ac4ba0b6f03e1eba98/docs/runbooks/nixie.md#restore-from-a-backup)
   with the original deployment key and v1 repositories only. Keep both workloads stopped during
   recovery.
5. After verification and owner approval, repeat step 3 with a second forward commit using the
   [online v1 revision](https://github.com/zgeoff/cloud/tree/8fc49ed0b66872799af4441b481806cd990ea2ec)
   for Nixie. Keep v2 stopped.
6. Before returning to v2, stop v1 writes and backups and reconcile intervening changes with the
   owner. Repeat step 3 for the forward commit restoring v2. Resume automation and OVH switches only
   after [checking the deploy](#check-a-deploy), verifying the v2 backup destinations and confirming
   that `deployed/prod` points to the restored v2 revision.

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
   use the profile hostname and the gateway model URL.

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
   [check the token](#check-the-impd-token) once all its secrets exist.

## Check the impd token

Check that the `nixie` token in impd can grant the secrets its sandboxes need. Restore the matching
`NIXIE_IMPD_TOKEN` through the deployment vault. Keep the encrypted v1 secrets for rollback.

## Deploy or upgrade

For a routine release, let the
[release bot](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks) update the
images and Pulumi kit together. Leave scheduled backups running. You can deploy without a manual
backup or trial restore.

When an apply changes nixie's image, it first runs the `nixie-store-backup` job and waits for the
upload. It suspends the CronJob meanwhile, so no nightly run starts beside its job. An apply that
keeps the image, and a first install, run no backup. A preview never shows the backup.

If the backup fails, the apply fails and nixie stays on the version it runs. Read the job's log in
the failed run, fix the cause, then rerun the failed jobs of the `Main` run. If an earlier backup
job is stuck, delete it with `nixie_kube delete job <job_name>`.

If someone cancels the run, the CronJob can stay suspended until the next apply, which resumes it.
To resume it sooner:

```bash
nixie_kube patch cronjob nixie-store-backup --type=merge -p \
  "'{\"metadata\":{\"annotations\":{\"geoff.cloud/suspended-for-update\":null}},\"spec\":{\"suspend\":false}}'"
```

If a rollout fails, read the [production apply run](prod-apply.md#read-a-run) and
[check the deploy](#check-a-deploy). A Git revert cannot undo a migration.

### Update a nixie that is down

The backup needs a running nixie. To ship a fix for a nixie that is down, set `updateWithoutBackup`
in stack config to the release that the fix pins. Set it in a PR of your own, merged before the
release bump or after it fails, because the release bot's PR takes only its pin files:

```yaml
geoff-cloud:nixie:
  updateWithoutBackup: <release>
```

Write the release as it appears in `image`, such as `1.2.3`. The apply then rolls that release out
with no backup, so your newest copy is the last one uploaded. The apply backs nixie up again before
a later release, and you can remove the setting at any time.

## Check a deploy

Before the verification token expires, run `bun run ops:store-nixie-verify-kubeconfig` with
`kubectl`, Kubernetes API access, read access to `cloud`, and read and write access to `nixie`.
Check for a new `nixie-prod-kubeconfig` in `nixie`. The command prints when the requested 90-day
token expires.

1. If the deploy check fails, read the doctor result in the release job before you retry. The check
   can fail after the `deployed/prod` tag moves. [Load the helpers](#set-up-the-commands) and run
   `nixie_kube exec nixie-0 -c nixie -- nixie health`. Expect exit 0 and status `ready`.
