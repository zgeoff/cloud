# The files service

The files service runs `files.geoff.cloud`, the file drop for agents' PR screenshots and the owner's
own files. It runs as the `files` StatefulSet in k3s, on a retained local-path volume that holds the
files and their SQLite metadata. Role tokens gate every write: one `owner` token, and an `agent`
token for each repo's agents. The cluster holds only their SHA-256 hashes. The `files-backup`
CronJob backs the volume up every night with restic to a `files` repository in R2. The service
deploys only when the stack config `files` is set.

## What holds what

| Item in the `cloud` vault | Holds                                                    | Read by            |
| ------------------------- | -------------------------------------------------------- | ------------------ |
| `files-owner-token`       | the `owner` token                                        | Pulumi, the owner  |
| `files-restic`            | the restic repository's password                         | Pulumi, the backup |
| `r2-files-backup`         | the R2 key, endpoint and bucket of the restic repository | Pulumi, the backup |

The prod apply job reads the same items from the `cloud-deploy` vault, so each item has a copy there
under the same name.

Each repo's agents have an agent token of their own, in the item `files-upload-token` in the repo's
own vault, such as `nixie`. Agents on an imp use the copy in the `imp` vault. The cloud repo holds
no copy of these tokens: the stack config `files.agentTokenDigests` maps each token's name to its
SHA-256 digest. On an imp, the atc daemon's `claude` and `boxxy` entries, in
[`configuration.nix`](../../nixos/hosts/geoffcloud/configuration.nix), set two variables in each
session: `CLOUD_FILES_URL`, the service's `/api/files` address, and `CLOUD_FILES_TOKEN_REF`, the
`op://` reference of `files-upload-token` in the `imp` vault.

## Deploy the first time

**CAUTION:** The first apply adds a public route. The `release` job of its `Main` run holds on the
tunnel route change, so the owner applies it by hand; see [the prod apply job](./prod-apply.md).

1. Merge the service. The `images` job of the `Main` run on `main` tests the image, and its
   `store-images` job publishes `ghcr.io/zgeoff/cloud-files:<commit>`. Take the digest from the
   run's summary.
2. Create the three items in the `cloud` vault, then copy each into `cloud-deploy`. Mint the owner
   token as 32 random bytes in hex:

   ```bash
   openssl rand -hex 32
   ```

   Mint at least one agent token with the steps in [Add an agent token](#add-an-agent-token).

3. In a PR, add the references to `.env` and the `files` object, with each agent token's digest, to
   `infra/Pulumi.prod.yaml`:

   ```bash
   FILES_OWNER_TOKEN=op://cloud/files-owner-token/credential
   FILES_RESTIC_PASSWORD=op://cloud/files-restic/password
   FILES_R2_ACCESS_KEY_ID=op://cloud/r2-files-backup/access-key-id
   FILES_R2_SECRET_ACCESS_KEY=op://cloud/r2-files-backup/secret-access-key
   FILES_R2_ENDPOINT=op://cloud/r2-files-backup/endpoint
   FILES_R2_BUCKET=op://cloud/r2-files-backup/bucket
   ```

   ```yaml
   geoff-cloud:files:
     image: ghcr.io/zgeoff/cloud-files:<commit>@sha256:<digest>
     hostname: files.geoff.cloud
     agentTokenDigests:
       nixie: <digest>
   ```

   Run `bun run ops:preview` and check that it adds the `files` namespace, its Secrets, Service,
   StatefulSet and backup CronJob, the shared tunnel's rule for `files.geoff.cloud` and its proxied
   record, and changes nothing else.

4. Merge the PR. The `release` job of the `Main` run holds the plan, so check the held plan against
   the preview, then apply it by hand, as [Answer a held run](./prod-apply.md#answer-a-held-run)
   says.
5. Check that the pod is up:

   ```bash
   ssh root@geoffcloud k3s kubectl -n files rollout status statefulset/files --timeout=300s
   ```

   Expect `statefulset rolling update complete`.

6. Check the public route, and that an upload without a token is refused:

   ```bash
   curl -sS https://files.geoff.cloud/healthz
   curl -sS -o /dev/null -w '%{http_code}\n' -F file=@shot.png https://files.geoff.cloud/api/files
   ```

   Expect `ok`, then `401`.

## Upload a file

On an imp, upload with `curl`, and send the token as a bearer token:

```bash
FILES_TOKEN="$(op read "$CLOUD_FILES_TOKEN_REF")"
curl -sS --oauth2-bearer "$FILES_TOKEN" -F file=@shot.png -F expires=7d "$CLOUD_FILES_URL"
```

Expect a JSON body with the file's `url`. `expires` takes `7d` (the default), `30d`, a date such as
`2026-12-01`, or `never` with the owner token.

## Add an agent token

1. Mint the token and write it to the repo's vault, with a token that can write that vault. Print
   only the digest:

   ```bash
   token="$(openssl rand -hex 32)"
   op item create --vault <vault> --category 'API Credential' --title files-upload-token "credential=$token" > /dev/null
   printf %s "$token" | sha256sum | cut -d' ' -f1
   unset token
   ```

2. In a PR, add the digest under a name for the repo to `files.agentTokenDigests` in
   `infra/Pulumi.prod.yaml`:

   ```yaml
   geoff-cloud:files:
     agentTokenDigests:
       nixie: <digest>
   ```

3. Merge it. The `release` job replaces the hash Secret `files-tokens` and rolls `files-0`.

## Upgrade the service

1. Merge the change. The `store-images` job of the `Main` run publishes the new commit's image, and
   the `pin-atc-gateway-images` job opens a pull request that pins its digest. Merge it: the
   `release` job of its run rolls `files-0`. The service is down for the restart.
2. To ship it by hand, apply the merged pin as [apply by hand](./workflows.md#apply-by-hand) says.

## Revoke a token

To revoke a repo's agent token, remove its entry from `files.agentTokenDigests` in a PR and merge
it, then remove the item from the repo's vault. To revoke the owner token:

1. Mint a new value with `openssl rand -hex 32`, and put it in the item in `cloud` and in its copy
   in `cloud-deploy`.
2. [Apply by hand](./workflows.md#apply-by-hand) from `main`. The `release` job of the `Main`
   workflow applies only a new commit, so it never runs for a change in 1Password alone. Expect both
   drift checks and the preview to show only one change: Pulumi replaces the hash Secret
   `files-tokens`.
3. The new Secret rolls `files-0`, and the old token stops working once the new pod is ready.
   Existing uploads stay.

## Back up now

```bash
ssh root@geoffcloud k3s kubectl -n files create job --from=cronjob/files-backup files-backup-manual-$(date +%s)
ssh root@geoffcloud k3s kubectl -n files logs -f job/<job-name>
```

`<job-name>` is the name that the create command prints.

Expect the log to end with restic's retention table and `snapshot <id> saved` above it.

## Restore from a backup

`deploy/files/restore-job.yaml` restores the volume from a snapshot. It checks the snapshot's copy
of the metadata before it changes anything, restores the files, replaces the metadata and its WAL,
and removes each file that the restored metadata does not list.

**CAUTION:** A restore replaces the metadata with the snapshot's. Every upload made after the
snapshot is lost. Back up first if those uploads still matter.

1. Stop the service, so nothing writes during the restore:

   ```bash
   ssh root@geoffcloud k3s kubectl -n files scale statefulset/files --replicas=0
   ssh root@geoffcloud k3s kubectl -n files wait --for=delete pod/files-0 --timeout=120s
   ```

   Expect `pod/files-0 condition met`.

2. Restore. To list the snapshots, first create the Job with `args: ["ls"]` set in the YAML. Then
   set `SNAPSHOT` to the one you pick, set `args` back to `["restore"]`, and create the Job again.
   Each create prints the Job's name, which is `<job-name>` below:

   ```bash
   ssh root@geoffcloud k3s kubectl create -f - < deploy/files/restore-job.yaml
   ssh root@geoffcloud k3s kubectl -n files logs -f job/<job-name>
   ```

   Expect `restored files.db: integrity_check ok, <n> uploads, <m> files without a row removed`.

3. Start the service, and check that an uploaded file serves again:

   ```bash
   ssh root@geoffcloud k3s kubectl -n files scale statefulset/files --replicas=1
   curl -sS -o /dev/null -w '%{http_code}\n' https://files.geoff.cloud/<id>/<filename>
   ```

   Expect `200` for an upload the snapshot holds that has not expired.

## Check a restore

Restore the latest snapshot into a scratch claim, so the live volume and the service stay as they
are.

1. Create the scratch claim:

   ```bash
   ssh root@geoffcloud k3s kubectl -n files create -f - << 'EOF'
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

2. Run the restore Job against it:

   ```bash
   sed 's/claimName: data-files-0/claimName: files-restore-check/' deploy/files/restore-job.yaml |
     ssh root@geoffcloud k3s kubectl create -f -
   ssh root@geoffcloud k3s kubectl -n files logs -f job/<job-name>
   ```

   Expect `restored files.db: integrity_check ok, <n> uploads, 0 files without a row removed`. The
   snapshot holds every upload that existed at its time, expired ones included, so `<n>` differs
   from today's list by the uploads made, removed or swept since. Record `<n>` rather than match it.

3. Delete the Job and the scratch claim:

   ```bash
   ssh root@geoffcloud k3s kubectl -n files delete job/<job-name> pvc/files-restore-check
   ```

4. Record the check, with the snapshot ID and the counts, on the issue that asked for it.
