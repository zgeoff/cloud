# Operate Nixie

Use this checkout only for an installation that already runs v2. Pulumi checks the UID of
`nixie-data` against `NIXIE_IMPORTED_CLAIM_UID` before rollout. If the claim is missing or the UID
differs, stop and find out which volume holds the imported store. Never substitute an empty claim.

## Test a backup on scratch storage

1. With read-only access to both v2 repositories,
   [fetch the chosen data snapshot](https://github.com/zgeoff/nixie/blob/v0.185.1/docs/runbooks/backup-and-restore.md#fetch-a-backup-from-storage).
   Use the latest published key snapshot even for older data. Stop if the fetch rejects the pair.
2. Follow only steps 2 through 5 of the
   [trial restore](https://github.com/zgeoff/nixie/blob/v0.185.1/docs/runbooks/backup-and-restore.md#after-a-forget)
   with the fetched copy and the original v2 root key. Use separate, empty data and files paths for
   the trial. Run it without a backup directory or access to production impd. Never mount the live
   claim.
3. Expect the isolated server to open the restored database. Stop it without resuming work. You
   don't need to change the live server or backup schedule.

## Recover v2

1. Get the owner's approval for the restore point and outage.
   [Test the backup](#test-a-backup-on-scratch-storage). Keep the retained v1 claim and repositories
   untouched.
2. Stop writes and scheduled backups. Wait for active Jobs to finish. Follow the
   [v2 restore procedure](https://github.com/zgeoff/nixie/blob/v0.185.1/docs/runbooks/backup-and-restore.md#restore)
   with the original v2 root key, the selected data snapshot and the latest published keys.
3. The restored store starts held. Check the restore point, files and pending work before resuming.

## Roll back to v1

1. Get the owner's approval for the outage and the loss of access to changes since import.
   Coordinate a pause in automatic releases, automatic merges and all OVH host switches. Wait for
   pending `Main` runs and the prod lease to clear. Allow only the reviewed recovery merges and
   manual applies until v2 is restored. If you cannot confirm that a merge will leave automation
   paused, stop before merging. A v1 health report fails the v2 switch checks. If checks fail before
   and after activation, the host can keep the new generation without advancing `deployed/host`.
2. Stop v2 writes and scheduled backups. Wait for active Jobs to finish. Keep `nixie-data`, the v2
   root key and both v2 repositories intact. Prepare a forward commit on current `main` with the
   Nixie deployment, configuration, pins and restore files from the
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
   Prefer the retained `data-nixie-0` claim. Both versions use the Secret name `nixie-backup`.
   Verify the v1 restore ConfigMaps and repository destinations without printing credentials. If
   needed, use the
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

1. If a release might migrate data,
   [hold the bump](../architecture/deployment/release-pins.md#pull-requests-and-merge-checks) until
   you have a fresh backup. A Git revert cannot undo a migration. Skip the trial restore for a
   release.

   [Load the helpers](#set-up-the-commands) and run
   `nixie_kube exec nixie-0 -c nixie -- nixie stage-backup`. Find the new folder with
   `nixie_kube exec nixie-0 -c nixie -- find /data/backup -name complete`. Note the new folder
   number and run the job below. If staging returns `set-waits`, run the job for the waiting backup
   first, then stage and send the fresh one.

   ```bash
   job="nixie-backup-$(date +%s)"
   nixie_kube create job --from=cronjob/nixie-backup "$job"
   nixie_kube wait --for=condition=complete "job/$job" --timeout=15m
   nixie_kube logs "job/$job" | grep backup.published
   ```

   Merge only after you see `backup.published` with the new folder number in `set`. If the scheduled
   job sent the backup first, check its logs for the same entry.

2. Check the release images and Pulumi kit together. After merge, read the
   [production apply run](prod-apply.md#read-a-run) and [check the deploy](#check-a-deploy).

## Check a deploy

Before the verification token expires, run `bun run ops:store-nixie-verify-kubeconfig` with
`kubectl`, Kubernetes API access, read access to `cloud`, and read and write access to `nixie`.
Check for a new `nixie-prod-kubeconfig` in `nixie`. The command prints when the requested 90-day
token expires.

1. If the deploy check fails, read the doctor result in the release job before you retry. The check
   can fail after the `deployed/prod` tag moves. [Load the helpers](#set-up-the-commands) and run
   `nixie_kube exec nixie-0 -c nixie -- nixie health`. Expect exit 0 and status `ready`.
