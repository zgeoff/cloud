# Operate Nixie

Pulumi checks the UID of `nixie-data` against `NIXIE_IMPORTED_CLAIM_UID` before rollout. If the
claim is missing or the UID differs, stop and find out which volume holds nixie's store. Never
substitute an empty claim.

## Back up now

The `nixie-store-backup` CronJob backs nixie up every night to the restic repository `nixie-store`
in nixie's R2 bucket. An apply that [changes nixie's image](#deploy-or-upgrade) runs it too. To run
it now, [load the helpers](#set-up-the-commands) and start a job from it.

Each run copies into a folder of its own under `/data/outgoing`, so it can overlap another one while
nixie runs. While nixie is stopped, the copy locks the store, so wait for it to end before you start
nixie or another backup.

```bash
job="nixie-store-backup-manual-$(date +%s)"
nixie_kube create job --from=cronjob/nixie-store-backup "$job"
nixie_kube wait --for=condition=Complete --timeout=30m "job/$job"
nixie_kube logs "job/$job" --all-containers
```

Expect the log to hold `backed up /data/nixie.db into /data/outgoing/<pod_name>/nixie` and
`snapshot <id> saved`. When `wait` times out, read the log for the cause:

- When the copy was refused, fix the cause in the log's `refused` line, and run the job again. After
  `refused unfinished`, read nixie's own log for the cause, because the job deletes its copy.
- When the upload failed, run the job again. The failed run removed its own copy.

`CronJobStale` fires when no run has succeeded for a day and a half.

## Get missing attachments back

When you see `this backup is not whole` in a backup's log, nixie can't find some of its attachments.
The job uploads the rest and succeeds. It deletes no older backup until a backup is whole again,
because an older one can hold the only copy. `NixieDegraded` fires once files have been missing for
15 minutes.

1. [Load the helpers](#set-up-the-commands), and [run a backup](#back-up-now). In its log, find each
   `missing <file_id>, <type>, uploaded <date>` line, and copy the file IDs.
2. Find the backups that hold a file. Do steps 1 and 2 of
   [the test](#test-a-backup-on-scratch-storage), with this value in step 1.

   ```bash
   fetch='[restic, find, --host, nixie, <file_id>]'
   ```

   Expect the log to name each snapshot that holds the file. Copy the ID of one, then delete the
   pod.

   ```bash
   nixie_kube delete pod nixie-restore
   ```

3. Do steps 1 and 2 of the test again, with these two values in step 1. The pod then mounts the live
   claim, and fetches only that file.

   ```bash
   fetch='[restic, restore, <snapshot_id>, --host, nixie, --include, /files/<file_id>, --target, /restore/nixie]'
   data='persistentVolumeClaim: { claimName: nixie-data }'
   ```

4. Copy the file back into nixie's folder. nixie can keep running.

   ```bash
   nixie_kube exec nixie-restore -c restore -- cp /restore/nixie/files/<file_id> /data/files/<file_id>
   ```

5. Delete the pod, then check nixie.

   ```bash
   nixie_kube delete pod nixie-restore
   nixie_kube exec nixie-0 -c nixie -- nixie health
   ```

   Expect status `ready`. When files are still missing, repeat from step 2 for each one.

If no backup holds a file, look for it in [the home server's copy](./home-copy.md#restore-a-dataset)
of `cluster-volumes`, which holds nixie's volume. Try each snapshot from between the upload and the
day the file went missing. If none holds it, ask nixie to forget the file by its ID, with the
owner's approval. You can't undo that.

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

## Recover nixie

You lose everything nixie wrote after the backup, and items the owner forgot since then come back.

1. Get the owner's approval for the restore point and the outage.
   [Test the backup](#test-a-backup-on-scratch-storage).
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

4. Create the pod of [the test](#test-a-backup-on-scratch-storage) or of
   [Recover nixie](#recover-nixie), with this value in step 1, so it fetches nothing itself. Then
   copy the backup in.

   ```bash
   fetch='["true"]'
   ```

   ```bash
   tar -cf - nixie | nixie_kube exec -i nixie-restore -c restore -- tar -xf - -C /restore
   ```

5. Go on with the restore step of that procedure. Delete your folder at the end, because it holds
   the keys beside the data.

## Set up the commands

1. Turn off tracing in Bash and run these helpers from the cloud checkout. Pass credential values
   through stdin or the environment because SSH logs remote command lines. After deploy, expect
   `nixie_kube get namespace nixie` to find the namespace. Once impd is available, expect
   `host_imp tokens list < /dev/null` to list the broker tokens.

   ```bash
   nixie_kube() { ssh root@geoffcloud-ovh k3s kubectl -n nixie "$@"; }
   host_imp() { ssh root@geoffcloud-ovh podman exec -i imp-host impz "$@"; }
   ```

## Check the impd token

Check that the `nixie` token in impd can manage nixie's sandboxes. Restore the matching
`NIXIE_IMPD_TOKEN` through the deployment vault.

## Deploy or upgrade

For a routine release, let the
[release bot](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks) update the
images and Pulumi kit together. Leave scheduled backups running. You can deploy without a manual
backup or trial restore.

When an apply changes nixie's image, it first runs the `nixie-store-backup` job and waits up to 10
minutes for it. If the backup fails, the apply fails and nixie stays on the version it runs. Read
the job's log in the failed run, then rerun the failed jobs of the `Main` run. If nixie isn't ready,
the apply waits up to 10 minutes for it. A nixie that stays not ready is updated with no backup, so
a fix for a broken one can roll out.

If a rollout fails, read the [production apply run](prod-apply.md#read-a-run) and
[check the deploy](#check-a-deploy). A Git revert cannot undo a migration.

## Check a deploy

Before the verification token expires, run `bun run ops:store-nixie-verify-kubeconfig` with
`kubectl`, Kubernetes API access, read access to `cloud`, and read and write access to `nixie`.
Check for a new `nixie-prod-kubeconfig` in `nixie`. The command prints when the requested 90-day
token expires.

1. If the deploy check fails, read the doctor result in the release job before you retry. The check
   can fail after the `deployed/prod` tag moves. [Load the helpers](#set-up-the-commands) and run
   `nixie_kube exec nixie-0 -c nixie -- nixie health`. Expect exit 0 and status `ready`.
