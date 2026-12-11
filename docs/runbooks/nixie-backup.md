# nixie's backup

Stage and publish a fresh backup before a deploy that adds a database migration. Inspect the data
and key repositories separately when you need to verify a backup or remove old copies of keys.
Rehearse a restore on a scratch volume with impd unreachable. For a live restore, follow
[Restore from a backup](./nixie.md#restore-from-a-backup). For the backup and restore design, read
[Nixie records and keys](../architecture/data/backup-and-recovery.md#nixie-records-and-keys).

## Back up now

1. Stage a fresh copy from the running nixie. Keep the sequence number from the command output.

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie stage-backup
   ```

   If a set is waiting for the backup Job, publish it with steps 2 and 3. Then return to step 1.

2. Create a Job from the backup CronJob to publish the staged copy to R2.

   ```bash
   job=nixie-backup-manual-$(date +%s)
   ssh root@geoffcloud k3s kubectl -n nixie create job --from=cronjob/nixie-backup "$job"
   ```

   Expect Kubernetes to report the Job name.

3. Confirm that the Job completed and published the sequence you staged.

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie logs -f "job/$job"
   ssh root@geoffcloud k3s kubectl -n nixie wait --for=condition=complete "job/$job" --timeout=30s
   ```

   Look for `backup.set_published` with your sequence. If another Job held the staging lock, check
   that Job's log for the sequence. If a forget operation withdrew your set, check for a
   `backup.set_published` event for the replacement set. If publication failed, fix the reported
   problem and stage a fresh set. A new Job skips sets with a receipt. To check when nixie last
   recorded a successful upload, read `last_upload_at` in `nixie health`.

## Read the repositories from a workstation

1. Define the helper in a shell from the cloud checkout. You need Bun, access to the pinned image
   through Docker, and access to the `cloud` vault through the 1Password CLI. Pass `nixie` for
   records or `nixie-keys` for record keys.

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
   ```

2. List the snapshots in each repository.

   ```bash
   nixie_restic nixie snapshots
   nixie_restic nixie-keys snapshots
   ```

   After a successful publication, expect one key snapshot and a data snapshot with matching
   `set-<sequence>` and `publish-<number>` tags. Compare both tags when both are present because
   nixie can reuse a sequence after a restore. If you find extra key snapshots or cannot find a
   data snapshot that matches the newest key snapshot, check the backup Job's log before relying
   on the pair.

## Purge a forgotten item from old snapshots

1. Find a `backup.set_staged` event in the live nixie log from after the forget operation finished.
   Find the `backup.set_published` event for the same sequence. If you cannot verify both events,
   use [Back up now](#back-up-now) after the forget operation finishes. Check that the key repository
   holds one snapshot from that publication or a later one.

2. List the data snapshots tagged `nixie`. List the files in each snapshot that predates the forget
   operation or that you cannot date.

   ```bash
   nixie_restic nixie snapshots --tag nixie --host nixie
   nixie_restic nixie ls <snapshot_id>
   ```

   If you find `keys.db` in the listing, record the snapshot ID.

3. Get the owner's approval for the exact IDs before you permanently delete those restore points and
   remove unreferenced data from the repository. Run the commands when the backup Job is idle and no
   restore is running.

   ```bash
   nixie_restic nixie forget <snapshot_id> <snapshot_id> &&
     nixie_restic nixie prune --max-unused 0
   ```

   Expect both commands to succeed. List the data snapshots again and confirm that none of the
   approved IDs remain.

## Test a restore

Run these steps from the cloud revision used to deploy the live restore configuration. Keep the
live nixie running. Give the rehearsal pod a scratch claim and an unreachable impd URL because startup
recovery can remove live sandboxes.

1. Create the scratch claim.

   ```bash
   ssh root@geoffcloud k3s kubectl create -f - < deploy/nixie/restore-check-claim.yaml
   ```

   Expect Kubernetes to create `nixie-restore-check`.

2. Create the restore Job with the running nixie image and the scratch claim. Check the rendered
   claim name before submitting the Job.

   ```bash
   image=$(ssh root@geoffcloud 'k3s kubectl -n nixie get pod nixie-0 -o "jsonpath={.spec.containers[?(@.name==\"nixie\")].image}"')
   manifest=$(sed -e 's/claimName: data-nixie-0/claimName: nixie-restore-check/' \
     -e "s#NIXIE_IMAGE#$image#" deploy/nixie/restore-job.yaml)
   test -n "$image" &&
     test "$(printf '%s\n' "$manifest" | awk '/claimName:/ {print $2}')" = nixie-restore-check &&
     printf '%s\n' "$manifest" | ssh root@geoffcloud k3s kubectl create -f -
   ```

   Keep the generated Job name.

3. Wait for the Job to complete and read the restore log.

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie wait --for=condition=complete job/<job_name> --timeout=300s
   ssh root@geoffcloud k3s kubectl -n nixie logs job/<job_name> -c restore
   ```

   Look in the restore log for confirmation that nixie restored both databases. If the Job stalls
   or fails, check its `fetch` log. If a concurrent backup removed the chosen key snapshot, the
   fetch container can retry with the newer snapshot.

4. Copy the live ConfigMap and set `imp.url` to an unreachable loopback port. Use the ConfigMap
   mounted by the live pod because Pulumi adds the `imp` section at deploy time.

   ```bash
   config=$(ssh root@geoffcloud 'k3s kubectl -n nixie get pod nixie-0 -o "jsonpath={.spec.volumes[?(@.name==\"config\")].configMap.name}"')
   live_config=$(ssh root@geoffcloud "k3s kubectl -n nixie get configmap $config -o 'jsonpath={.data.config\.yaml}'")
   printf '%s\n' "$live_config" |
     sed 's#^\(imp: {"url":"\)[^"]*"#\1http://127.0.0.1:1"#' |
     ssh root@geoffcloud k3s kubectl -n nixie create configmap nixie-restore-check --from-file=config.yaml=/dev/stdin
   ```

   Expect Kubernetes to create the rehearsal ConfigMap.

5. Read back the stored impd URL before you start the pod.

   ```bash
   ssh root@geoffcloud "k3s kubectl -n nixie get configmap nixie-restore-check -o 'jsonpath={.data.config\.yaml}'" |
     sed -n 's#^imp: {"url":"\([^"]*\)".*#\1#p'
   ```

   Expect exactly `http://127.0.0.1:1`. If you see any other output or see no output, stop and clean
   up.

6. Start the rehearsal pod with the same image and the live Secret that unlocks the restored data.

   ```bash
   secrets=$(ssh root@geoffcloud 'k3s kubectl -n nixie get pod nixie-0 -o "jsonpath={.spec.volumes[?(@.name==\"secrets\")].secret.secretName}"')
   sed -e "s#NIXIE_IMAGE#$image#" -e "s#NIXIE_SECRETS#$secrets#" deploy/nixie/restore-check-pod.yaml |
     ssh root@geoffcloud k3s kubectl create -f -
   ```

   Expect Kubernetes to create the pod on the scratch claim.

7. Check that nixie opened the databases and started serving HTTP.

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie logs nixie-restore-check | grep -E '"(writer.started|http.listening)"'
   ssh root@geoffcloud k3s kubectl -n nixie exec nixie-restore-check -- nixie health --live
   ```

   Expect both log events and a passing liveness check. The isolated pod cannot reach readiness.
   Leave the restored nixie paused.

8. Delete the rehearsal resources. When you delete the scratch claim, Kubernetes deletes its volume.
   If you stopped early, name only the resources you created.

   ```bash
   ssh root@geoffcloud k3s kubectl -n nixie delete pod/nixie-restore-check configmap/nixie-restore-check pvc/nixie-restore-check job/<job_name>
   ```

   Confirm that Kubernetes reports each named resource as deleted.
