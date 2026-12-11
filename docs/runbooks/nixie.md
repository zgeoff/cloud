# Operate nixie

Deploy and check nixie, update its credentials, or recover its data. Run workstation commands in Bash from the cloud checkout, with SSH access to `root@geoffcloud`. Follow the [production apply runbook](./prod-apply.md) for changes that go through Pulumi. Keep the original deployment key available for a restore. See [Backup and recovery](../architecture/data/backup-and-recovery.md#nixie-records-and-keys) for what each backup holds.

## Set up the commands

Set `NIXIE_IMAGE` to the digest-pinned server image for the release you are working on. Define the shell functions below and edit the release's secrets with the SOPS binary in its server image. Read 1Password values with shell tracing off and pass them on stdin or in the environment.

```bash
NIXIE_IMAGE='ghcr.io/zgeoff/nixie:<version>@sha256:<digest>'
nixie_kube() { ssh root@geoffcloud k3s kubectl -n nixie "$@"; }
host_imp() { ssh root@geoffcloud podman exec -i imp-host impz "$@"; }
sops_nixie() {
  local recovery_key
  recovery_key=$(op read op://cloud/nixie-age-recovery/credential) || return
  SOPS_AGE_KEY="$recovery_key" docker run --rm -i --user "$(id -u):$(id -g)" \
    -e HOME=/tmp -e SOPS_AGE_KEY -v "$PWD/deploy/nixie:/w" -w /w \
    --entrypoint /usr/local/bin/sops "$NIXIE_IMAGE" "$@"
}
```

## Change a secret

1. Pipe the replacement value from 1Password into SOPS. Use the full key path, such as `["connector_credentials"]["atc_token"]`. Expect SOPS to save the encrypted value.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://<vault>/<item>/<field>' | jq -Rse 'select(length > 0)' |
       sops_nixie set --value-stdin secrets.sops.yaml '["<key>"]'
   )
   ```

2. If you rotate the VAPID key pair, update `channels.push.vapid_public_key` in `deploy/nixie/config.yaml` and `["settings"]["vapid_private_key"]` in the encrypted secrets together. Browsers need to subscribe again with the new public key. If you changed the host age identity, update its public recipient in `deploy/nixie/.sops.yaml`. Run `sops_nixie updatekeys -y secrets.sops.yaml` and check for the new recipient in the secrets file.
3. Run `sops_nixie decrypt --output-type json secrets.sops.yaml | jq -c 'keys'` to verify recovery access without printing values. Expect `connector_credentials`, `definitions_export_app_key`, `deployment_key`, `impd_token` and `settings`.
4. For an existing deployment, open a PR. After it merges, check the `Main` release job and [verify the rollout](#check-a-deploy). Expect the replacement pod to read the new Secret.

If an age identity is exposed, check every revision encrypted to its recipient for credentials to rotate. Follow [Leak response](./leak-response.md) and keep the deployment key required by any backup you need to recover.

## Add nixie's model secrets to impd

Before deploying a new profile, add its secret and authorize nixie's token to grant it. See [Model spend](../architecture/compute/model-spend.md) for the request path.

1. In the checkout with the profiles you will deploy, use the commands below to derive each profile's secret name and match its host to an item in the `cloud` vault. Keep `model_secrets` for minting the token and rotating the credentials.

   ```bash
   model_secrets=$(
     set -o pipefail
     bun -e 'const c = Bun.YAML.parse(await Bun.file("deploy/nixie/config.yaml").text()); for (const [id, p] of Object.entries(c.models.profiles)) console.log(id, p.auth_header ?? "bearer", new URL(p.base_url).hostname)' |
       while read -r profile header host; do
         case "$host" in
           api.anthropic.com) item=nixie-model-credential ;;
           openrouter.ai) item=nixie-openrouter-credential ;;
           chatgpt.com) item=model-gateway-gpt-6-luna-route-key ;;
           *) printf 'No credential item for %s\n' "$host" >&2; exit 1 ;;
         esac
         digest=$(printf '%s\n%s\n%s' "$profile" "$header" "$host" | sha256sum) || exit 1
         printf 'nixie-model-%.19s %s %s\n' "$digest" "$host" "$item"
       done
   )
   ```

   Expect one line per profile. If a host has no item, set up its credential and add its mapping before continuing. For `chatgpt.com`, use the [gateway route key](./model-gateway.md#add-the-chatgpt-plan-route).

2. Add each missing secret using its `<secret>`, `<host>` and `<item>` from step 1. Confirm that the name and upstream appear in `host_imp secret ls < /dev/null`.

   ```bash
   (
     set -o pipefail
     op read --no-newline 'op://cloud/<item>/credential' |
       host_imp secret add '<secret>' --kind static --hosts '<host>' \
         --header authorization --scheme bearer --upstream http://10.88.0.1:8789
   )
   ```

3. In the profile's PR, add the secret names to the grantable list in `infra/impd/build-impd-token-specs.ts`. Keep the entries that existing sandboxes still need. Check the plan for the existing grants and the added names.

## Mint nixie's impd token

1. Add the missing model secrets first. Compare the names in `infra/impd/build-impd-token-specs.ts` with the names in impd. Restore any missing secret that a profile or existing sandbox still needs. For a clean install, remove unused names from the Pulumi list. Set `grantable` to the approved names, comma-separated. Check that every approved name exists in impd before you mint the token.
2. Send the new token straight to SOPS.

   ```bash
   (
     set -o pipefail
     host_imp token new nixie --scope manage --imps "'nixie-*'" --grantable "$grantable" \
       --image-ref-prefix ghcr.io/zgeoff/nixie- < /dev/null |
       tr -d '\n' | jq -Rse 'select(length > 0)' |
       sops_nixie set --value-stdin secrets.sops.yaml '["impd_token"]'
   )
   ```

   Expect SOPS to exit successfully. If impd minted the token but SOPS failed, confirm which token you created. Remove that token with `host_imp token rm nixie < /dev/null` and retry. impd returns the token value only when you mint it.
3. Verify recovery access with step 3 of [Change a secret](#change-a-secret). Follow step 4 for an existing deployment, or [continue the first deploy](#deploy-or-upgrade). Manage the grantable list in Pulumi.

## Rotate a model credential

1. Find the host's vault item in [Add nixie's model secrets to impd](#add-nixies-model-secrets-to-impd). Save the new value there. Compare the digests of the saved value and the source value locally. Record the names and grants from `host_imp secret ls < /dev/null`.
2. For each secret for that host, repeat the add command with `--replace` and the same binding. Check the listing for the same names and grants after rotation. To change the binding, follow [the model gateway procedure](./model-gateway.md#send-nixies-model-requests-through-the-gateway).
3. Wait for the next real turn because a production test turn writes to the owner's conversation. Check `host_imp audit --limit 1000 < /dev/null` for a successful request to that host after the replacement. If the host rejects the credential, correct the vault item and repeat the replacement.
4. For the Claude setup token, update the copy in `cloud-deploy` too. [Apply through Pulumi](./prod-apply.md) to update the preview service's `preview-model-counted` secret.

## Deploy or upgrade

1. For the first deploy, [add model secrets](#add-nixies-model-secrets-to-impd) and [mint the impd token](#mint-nixies-impd-token). In the PR that adds the encrypted token, set `geoff-cloud:nixie` in `infra/Pulumi.prod.yaml` with the hostname and pinned server and web images. If you configure `coding.atc`, set `connector_credentials.atc_token` in the encrypted secrets. If you set backup credentials, pin the same release's backup image. Check the preview for workload creation.
2. For an upgrade, review the [release bump](./release-check.md#review-a-bump) or [pin the release by hand](./release-check.md#pin-a-release-by-hand). Before merging a bump with migrations, [back up now](#back-up-now) and record the published set. For a gateway change, follow [Upgrade the gateway](./model-gateway.md#upgrade-the-gateway).
3. Follow the [production apply runbook](./prod-apply.md#read-a-run) after the merge. If the sandbox image Job fails, read the apply log to find the cause before you retry. See [Guest images](../architecture/deployment/guest-images.md#nixie-sandbox-images).
4. [Check the deploy](#check-a-deploy). For a bump marked `sandbox-images-changed`, [pin the images](#pin-nixies-sandbox-images) after nixie is ready.

## Check a deploy

1. Run `nixie_kube exec nixie-0 -c nixie -- nixie health`. Check that every dependency is ready. From the tailnet, run `curl -fsS https://nixie.geoff.cloud/health/live` and expect HTTP success. Check the API and doctor results in the [production apply run](./prod-apply.md#read-a-run).
2. Run `bun run nixie:check-stream` to check the ingress stream. Expect `stream check passed`. If revocation fails, revoke the reported session in nixie's device list.
3. Run `bun run nixie:check-sandbox 100.69.47.33:443` to check fetch sandbox egress. If you change the target, use a tailnet address and port where a service is listening. Expect `fetch sandbox check passed`. If cleanup fails, remove the check imp with the name the command reports.

## Pin nixie's sandbox images

1. Read the manifests for the deployed server image and the previous server image. For each reference, run `docker run --rm --entrypoint nixie <server_image> sandbox-manifest | jq -r '.[].name'`. Keep both lists.
2. Pin each name in the deployed manifest. Use `impz image pin <name>` with nixie's token in an authenticated CLI session, or `host_imp image pin <name> < /dev/null` from the host. Expect each name to show as pinned in the image list. See [Guest images](../architecture/deployment/guest-images.md#nixie-sandbox-images) for the scoped permission.
3. List pins with `host_imp image ls --json < /dev/null` and guest image names with `host_imp ls --json < /dev/null`. Compare the pinned `nixie-*` images with both manifests and every guest, including sleeping guests. If any listing fails, stop before unpinning images.
4. Unpin a name only when neither manifest nor any guest uses its image. If names share an artifact, keep the pin while either manifest or any guest needs one of those names. Use `host_imp image unpin <name> < /dev/null` and check the image listing again. Once unpinned, an unused image is eligible for eviction.

## Replace nixie's StatefulSet

Use a maintenance window. Nixie is down during replacement. Keep `data-nixie-0` so the new pod mounts the existing data.

1. Read the [held plan](./prod-apply.md#answer-a-held-run). Proceed only if the plan replaces the StatefulSet `nixie` and keeps its claim and volume.
2. [Back up now](#back-up-now). Record the published set and the claim's UID and volume.

   ```bash
   nixie_kube get pvc data-nixie-0 \
     -o custom-columns=UID:.metadata.uid,VOLUME:.spec.volumeName,CLASS:.spec.storageClassName
   nixie_kube get pv '<volume>' \
     -o custom-columns=NAME:.metadata.name,RECLAIM:.spec.persistentVolumeReclaimPolicy
   ```

   Expect `local-path-retain` for the claim and `Retain` for the bound volume. Confirm both databases are present with `nixie_kube exec nixie-0 -c nixie -- ls -l /data`.
3. Apply the [held revision](./prod-apply.md#answer-a-held-run) in the window. Expect the old pod to stop and the replacement pod to start. If the apply stops after removing the StatefulSet, keep the claim. Fix the apply failure and retry from the held revision.
4. Repeat the claim and volume checks and confirm that both databases are present. Expect the same UID and volume. [Check the deploy](#check-a-deploy) once the new pod is up.

## Back up now

1. Let any active backup Job finish. Run the CronJob by hand once to publish any waiting set.

   ```bash
   job=nixie-backup-manual-$(date +%s)
   nixie_kube create job --from=cronjob/nixie-backup "$job"
   nixie_kube logs -f "job/$job"
   ```

   Check that the Job completed. If a set was waiting, expect `backup.set_published`. If publication failed, fix the reported cause and stage a fresh set because a new Job skips sets with a receipt.
2. Run `nixie_kube exec nixie-0 -c nixie -- nixie stage-backup`. Expect the command to report the staged sequence. If a set is still waiting, check the previous Job and retry once nixie has processed its receipt.
3. Repeat step 1 with a fresh Job name. Expect `backup.set_published` for the sequence you staged. If nixie withdrew the set after a forget, confirm publication of the replacement before you rely on that backup.

## Read the backup repositories

1. From the repo root, run restic from the pinned backup image. You need Docker, Bun and access to the `cloud` vault.

   ```bash
   nixie_restic() {
     local repo="$1" item endpoint bucket image
     shift
     case "$repo" in
       nixie) item=nixie-restic ;;
       nixie-keys) item=nixie-key-restic ;;
       *) return 2 ;;
     esac
     endpoint=$(op read op://cloud/r2-nixie-backup/endpoint) || return
     bucket=$(op read op://cloud/r2-nixie-backup/bucket) || return
     image=$(bun -e 'console.log(Bun.YAML.parse(await Bun.file("infra/Pulumi.prod.yaml").text()).config["geoff-cloud:nixie"].backupImage)') || return
     RESTIC_PASSWORD="op://cloud/$item/password" \
       AWS_ACCESS_KEY_ID=op://cloud/r2-nixie-backup/access-key-id \
       AWS_SECRET_ACCESS_KEY=op://cloud/r2-nixie-backup/secret-access-key \
       op run -- docker run --rm -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID \
       -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION=auto --entrypoint restic \
       "$image" --no-cache -r "s3:$endpoint/$bucket/$repo" "$@"
   }
   nixie_restic nixie snapshots
   nixie_restic nixie-keys snapshots
   ```

2. Match `set-<sequence>` tags across repositories. If both snapshots have `publish-<number>` tags, match those too. After a successful publication, expect one key snapshot and a matching data snapshot. If a publication is incomplete, see [Backup and recovery](../architecture/data/backup-and-recovery.md#nixie-records-and-keys).

## Purge a forgotten item from old snapshots

1. Check nixie's log for publication of a set that nixie staged after the forget. If you cannot verify publication, [back up now](#back-up-now). [List the repositories](#read-the-backup-repositories) and expect one key snapshot from that publication or a later one.
2. In the data repository, run `nixie_restic nixie snapshots --tag nixie --host nixie`. Use `nixie_restic nixie ls <snapshot_id>` to check each legacy snapshot for `keys.db`. Record the IDs that could still hold the forgotten key.
3. Forgetting a snapshot permanently removes its entire restore point. With the owner's approval, run `nixie_restic nixie forget <snapshot_id>` for each approved ID, then run `nixie_restic nixie prune --max-unused 0`. Run both while backups and restores are idle. List the snapshots again and expect those IDs to be absent.

### Check imp backups for nixie sandboxes

1. List imp backup snapshots for tags beginning with `imp=nixie-`. Use impd's repository configuration inside imp-host.

   ```bash
   host_restic() {
     ssh root@geoffcloud "podman exec imp-host sh -c 'export RESTIC_REPOSITORY=\$IMP_BACKUP_REPOSITORY RESTIC_PASSWORD_FILE=\$IMP_BACKUP_PASSWORD_FILE; restic $*'" < /dev/null
   }
   host_restic snapshots --no-lock --json |
     jq -r '.[] | select(any(.tags[]?; startswith("imp=nixie-"))) | .short_id'
   ```

   Expect no IDs. If a snapshot has the tag `excluded=nixie-<id>`, the backup skipped that guest.
2. If you find a copy, check `host_imp ls --json < /dev/null` for `"backup": false` on each nixie sandbox. Before removing an old restore point, wait for a newer backup that excludes the nixie sandboxes.
3. Forgetting a snapshot also removes its copies of other guests. With the owner's approval, run `host_restic forget <snapshot_id>` for the approved IDs and then `host_restic prune` between impd backup runs. Repeat the listing and verify the approved IDs are gone.

## Restore from a backup

A restore replaces the live records and device sessions with the backup's state. If you need the current data, [back up now](#back-up-now) before choosing the restore point. Use the backup's original `deployment_key`. On a rebuilt host, use the recovery age identity to recover the key from the encrypted secrets. Deploy that key before starting nixie on the restored claim.

1. [List the repositories](#read-the-backup-repositories) and choose the restore point. Use the default to restore the newest key set and its matching data snapshot. For older data, set `SNAPSHOT` in the Job's input YAML to a data snapshot with a `set-<sequence>` tag. The Job still uses the newest keys, which preserve forgets made after that data snapshot.
2. Get the owner's approval to replace the live databases. Stop nixie and suspend backups in a maintenance window with no production apply.

   ```bash
   nixie_kube scale statefulset/nixie --replicas=0
   nixie_kube wait --for=delete pod/nixie-0 --timeout=120s
   ssh root@geoffcloud "k3s kubectl -n nixie patch cronjob nixie-backup -p '{\"spec\":{\"suspend\":true}}'"
   ssh root@geoffcloud "k3s kubectl -n nixie get cronjob nixie-backup -o 'jsonpath={.status.active}'"
   ```

   Wait for Kubernetes to delete the pod and for every backup Job to finish. Check the CronJob status for scheduled Jobs and check manual Jobs separately.

3. From the applied revision, create the restore Job with the stopped StatefulSet's image. For an older data snapshot, set `SNAPSHOT` in a copy of the manifest and set `restore_manifest` to that copy's path.

   ```bash
   image=$(ssh root@geoffcloud 'k3s kubectl -n nixie get statefulset nixie -o "jsonpath={.spec.template.spec.containers[?(@.name==\"nixie\")].image}"')
   test -n "$image" && sed "s#NIXIE_IMAGE#$image#" "${restore_manifest:-deploy/nixie/restore-job.yaml}" | nixie_kube create -f -
   ```

   Use the generated Job name in `nixie_kube logs job/<job-name> -c restore`. Expect a completed Job and `nixie restored nixie.db and keys.db from /tmp/nixie-backup`. For a fetch failure, read the `fetch` container's log. If the Job stops partway through replacing the databases, complete the restore before restarting nixie.

4. Scale `statefulset/nixie` back to one replica. Once the pod starts paused, run `nixie_kube exec nixie-0 -c nixie -- nixie recovery`. Expect the backup time and a list of tasks to review. Check what those tasks did after the backup and which triggers could run again.
5. With the owner's approval, run `nixie_kube exec nixie-0 -c nixie -- nixie resume`. Expect `{"paused":null}`. The next successful backup can replace the key snapshot used for the restore.
6. Repeat the CronJob patch in step 2 with `"suspend":false`. Check that the patch succeeded. [Check the deploy](#check-a-deploy) and record the snapshot IDs, time and reason for the restore.

## Test a restore

Use the cloud revision deployed to production. Keep the rehearsal pod from connecting to live impd because startup recovery could remove the live sandboxes.

1. Create the scratch claim and a restore Job that uses it.

   ```bash
   nixie_kube create -f - < deploy/nixie/restore-check-claim.yaml
   image=$(ssh root@geoffcloud 'k3s kubectl -n nixie get pod nixie-0 -o "jsonpath={.spec.containers[?(@.name==\"nixie\")].image}"')
   manifest=$(sed -e 's/claimName: data-nixie-0/claimName: nixie-restore-check/' \
     -e "s#NIXIE_IMAGE#$image#" deploy/nixie/restore-job.yaml)
   test -n "$image" && test "$(awk '/claimName:/ {print $2}' <<< "$manifest")" = nixie-restore-check &&
     nixie_kube create -f - <<< "$manifest"
   ```

   Check that Kubernetes created the claim and the Job. Wait for the Job to complete and check its `restore` log for the success line shown in [Restore from a backup](#restore-from-a-backup). If the Job fails, check the `fetch` log.
2. Copy the live ConfigMap with the impd URL set to a closed loopback port. Check the impd URL in the saved copy before creating the rehearsal pod.

   ```bash
   config=$(ssh root@geoffcloud 'k3s kubectl -n nixie get pod nixie-0 -o "jsonpath={.spec.volumes[?(@.name==\"config\")].configMap.name}"')
   ssh root@geoffcloud "k3s kubectl -n nixie get configmap $config -o 'jsonpath={.data.config\.yaml}'" |
     sed 's#^\(imp: {"url":"\)[^"]*"#\1http://127.0.0.1:1"#' |
     nixie_kube create configmap nixie-restore-check --from-file=config.yaml=/dev/stdin
   ssh root@geoffcloud "k3s kubectl -n nixie get configmap nixie-restore-check -o 'jsonpath={.data.config\.yaml}'" |
     bun -e 'console.log(Bun.YAML.parse(await Bun.stdin.text()).imp.url)'
   ```

   Proceed only if the command prints `http://127.0.0.1:1`.
3. Start the rehearsal pod with the image from step 1 and the live Secret.

   ```bash
   secrets=$(ssh root@geoffcloud 'k3s kubectl -n nixie get pod nixie-0 -o "jsonpath={.spec.volumes[?(@.name==\"secrets\")].secret.secretName}"')
   sed -e "s#NIXIE_IMAGE#$image#" -e "s#NIXIE_SECRETS#$secrets#" deploy/nixie/restore-check-pod.yaml |
     nixie_kube create -f -
   ```

   Expect `writer.started` and `http.listening` in `nixie_kube logs nixie-restore-check`. Confirm liveness with `nixie_kube exec nixie-restore-check -- nixie health --live`. Leave the rehearsal paused.
4. Deleting the scratch claim removes the rehearsal volume. Delete only the scratch objects you created. Run `nixie_kube delete pod/nixie-restore-check configmap/nixie-restore-check pvc/nixie-restore-check job/<job-name>` and expect each named object to be deleted.

## Enrol a device

1. Run `nixie_kube exec nixie-0 -c nixie -- nixie enrol-code` to get a one-time code.
2. Open `https://nixie.geoff.cloud` on the device. Enter the code before it expires. Check that the device is signed in.

## Reset nixie's data

1. A reset deletes records and memory. If you need the history, [back up now](#back-up-now). Run `bun run nixie:reset --dry-run` to confirm which devices will stay signed in.
2. With the owner's approval, run `bun run nixie:reset --confirm`. Expect `reset done` and a restart of the nixie container.
3. [Check the deploy](#check-a-deploy) after nixie restarts.

## Renew the certificate

If you see a certificate renewal in the preview, follow the [manual apply procedure](./workflows.md#apply-by-hand) before the certificate expires. From the tailnet, check the certificate at `https://nixie.geoff.cloud` and expect a later expiration date.

## Renew the prod check's kubeconfig

Before the prod doctor's kubeconfig expires, run `bun run ops:store-nixie-verify-kubeconfig` from a 1Password session with access to the `cloud` and `nixie` vaults. Check the stored item and expiry in the command output. Use that expiry to schedule the next renewal.

## Failures

1. If the image Job blocks the apply, read its log in the release job. For a memory refusal, check [guest memory](../architecture/compute/guest-memory.md) before freeing capacity. Retry the held apply after correcting the cause.
2. If the pod starts but definitions stay unready, read the log with `nixie_kube logs nixie-0 -c git-sync`. Resolve fetch failures and check that definitions are ready after a successful sync.
3. If the pod keeps restarting after a Secret update, read the log with `nixie_kube logs nixie-0 -c nixie --previous`. For a decryption failure, check the host age recipient. For a missing value, [update the encrypted secret](#change-a-secret). Expect the next rollout to pass [the deploy checks](#check-a-deploy).
