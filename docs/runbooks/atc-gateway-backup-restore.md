# Back up and restore the atc gateway

Back up the gateway before a change that could damage its databases. To recover the gateway's stored
state, restore a snapshot from Cloudflare R2. During a restore, you take the gateway offline and
replace the databases with their copies from the snapshot. See
[Backup and recovery](../architecture/data/backup-and-recovery.md#cluster-databases-and-uploaded-files)
for what the backup covers.

## Back up now

1. Leave the gateway running. When no other gateway backup or restore is running, start a Job from
   the backup CronJob. Run the command from the repo root.

   ```sh
   job=$(bun run ops:host -- "k3s kubectl -n atc create job --from=cronjob/atc-gateway-backup backup-manual-$(date +%s) -o name")
   ```

   Expect a Job name in `job`.

2. Wait for the backup to complete before you change the gateway.

   ```sh
   bun run ops:host -- "k3s kubectl -n atc wait --for=condition=complete --timeout=10m $job"
   bun run ops:host -- "k3s kubectl -n atc logs $job"
   ```

   Expect the wait to succeed and the logs to show the saved snapshot ID.

## Restore

1. Confirm that the `atc-gateway-state` claim and the `atc-gateway-backup` Secret exist in the `atc`
   namespace. If you need to keep the current state, complete a fresh backup first. Get the owner's
   approval before replacing the databases.

2. Make a local copy of the restore manifest and edit only the copy.

   ```sh
   restore_manifest=$(mktemp)
   cp images/atc-gateway/restore-job.yaml "$restore_manifest"
   ```

   In the copy, set the container's `args` to `["ls"]`. Run the Job before you stop the gateway.

   ```sh
   job=$(bun run ops:host -- 'k3s kubectl create -f - -o name' < "$restore_manifest") &&
     bun run ops:host -- "k3s kubectl -n atc wait --for=condition=complete --timeout=10m $job" &&
     bun run ops:host -- "k3s kubectl -n atc logs $job"
   ```

   Expect a list of the gateway's snapshots. Choose the ID of the snapshot you want to restore. Set
   `args` back to `["restore"]` and set `SNAPSHOT` to that ID in the copy.

3. Check the CronJob schedule before you scale the gateway to zero. Keep deploys, backups and other
   Jobs that use the claim out of the restore window.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc scale deploy/atc-gateway --replicas=0' &&
     bun run ops:host -- 'k3s kubectl -n atc get pods -l app=atc-gateway -o name'
   ```

   Repeat the pod check until it succeeds with empty output. Wait for terminating pods to exit.

4. Create the restore Job and wait for it to complete.

   ```sh
   job=$(bun run ops:host -- 'k3s kubectl create -f - -o name' < "$restore_manifest") &&
     bun run ops:host -- "k3s kubectl -n atc wait --for=condition=complete --timeout=10m $job"
   ```

   Expect the Job to reach `Complete`. If the wait fails, check the Job status and logs. Keep the
   gateway stopped until you confirm the restore succeeded.

5. Start the gateway and wait for the deployment to become ready. Run the gateway readiness check
   from the repo root.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc scale deploy/atc-gateway --replicas=1' &&
     bun run ops:host -- 'k3s kubectl -n atc rollout status deploy/atc-gateway --timeout=5m' &&
     bun scripts/check-atc-gateway-readiness.ts
   ```

   Expect the readiness check to exit zero. If a client's OAuth grant was issued after the snapshot,
   ask the user to sign in again. Record the snapshot ID, restore time and reason.

## Rehearse a restore

1. Run `bun run test:atc-gateway-fixture` to test the restore with a local restic repository. Expect
   the fixture suite to pass.
2. To check an R2 snapshot, point the copy of the restore manifest at a scratch claim. Run the
   restore Job against that claim and wait for `Complete`. Start a separate gateway on the scratch
   claim and check that `atc-gateway clients` lists the expected OAuth clients.
