# Operate the boxxy server

Connect boxxy to atc, worker sessions, GitHub and Pepys. Use the owner listener to register an MCP
client or a notice session with the boxxy CLI. To recover the store, stop the server and keep other
jobs off its volume until you finish the restore. See
[Identity and credentials](../architecture/network/identity-and-credentials.md) for how boxxy
authenticates and [Backup and recovery](../architecture/data/backup-and-recovery.md) for what the
backups contain.

## Register boxxy with the atc gateway

1. Check that the gateway build pin in `images/atc-gateway/versions.env` and the deployed
   `atcGateway.image` pin both use atc 7.14.0 or later. If either pin is older, upgrade the gateway
   first.
2. Generate a secret with the prefix `atcs_` and 32 random bytes encoded as hex. Store it as the
   `credential` of `boxxy-atc-token` in both `cloud` and `cloud-deploy`. Create both items before
   adding or enabling the `BOXXY_ATC_TOKEN` reference in `.env`.
3. In the geoffcloud daemon config under `nixos/hosts/geoffcloud/`, grant the principal
   `service:boxxy` only the `geoffcloud` target. If you changed the grant, land it and
   [switch the host](./workflows.md#switch-the-host) before you start a boxxy session.
4. [Preview and apply](./workflows.md#change-infrastructure) the token change. Expect a gateway
   rollout that uses the new service-token Secret. If boxxy is running, expect a StatefulSet rollout
   too.
5. After deploying boxxy, run an item that starts a session. Check that boxxy starts the session on
   `geoffcloud` through the atc gateway.

## Deploy the first time

1. Prepare the gateway client and daemon principal using
   [Register boxxy with the atc gateway](#register-boxxy-with-the-atc-gateway). Enable impd in the
   stack so boxxy can get the cloud host's trust document.
2. Create the `boxxy-worker-token` item in `cloud` and `cloud-deploy` before adding or enabling its
   reference in `.env`. Use the same reference for boxxy and the impd broker. To enable backups,
   prepare all five `BOXXY_RESTIC_*` and `BOXXY_R2_*` references together and set
   `atcGateway.backupImage`.
3. Follow steps 1–3 of [Add a repository](#add-a-repository) to prepare the repo sources and any
   credential for cloning private repos. Set `boxxy` in `infra/Pulumi.prod.yaml` with the tested
   image digest, and set `runner` and `spawn.target` to `geoffcloud`. Use an empty
   `atc.trustedFolders` map for git sources. See
   [Release pins](../architecture/deployment/release-pins.md) to find the image.
4. Preview and apply. Expect the `boxxy` StatefulSet to become ready and, if you configured backups,
   the `boxxy-backup` CronJob to appear. Check a worker session using the procedure below.

## Let sessions reach the server

1. If you changed the worker relay or the `boxxy` agent's auth profile, land the change and
   [switch the host](./workflows.md#switch-the-host).
2. Preview and apply the worker token from `boxxy-worker-token` in both deploy vaults. In the plan,
   check that boxxy and the impd secret `boxxy` take the same token and that `atc-cloud` can grant
   that secret.
3. On the host, check that the broker uses the `boxxy` binding to forward requests for
   `boxxy.imp.internal` to the worker relay with identity enabled. Check that `atc-cloud` lists
   `boxxy` as grantable.

   ```sh
   bun run ops:host -- 'podman exec imp-host impz secret ls'
   bun run ops:host -- 'podman exec imp-host impz token ls'
   ```

4. Run a boxxy item and check that boxxy accepts the worker's attempt report. The broker adds the
   worker token and signed imp identity.

## Rotate a token

1. Update the token's item in `cloud` and `cloud-deploy`. When you rotate the worker token, keep its
   broker binding so existing grants still work.
2. [Apply by hand](./workflows.md#apply-by-hand). In the baseline check and preview, look for the
   boxxy token Secret and rollout. For a worker token, look for an update to the impd secret. For
   either atc token, look for the gateway's service-token Secret and rollout. Proceed only when the
   differences match the rotation.
3. After the apply, expect zero drift. Repeat the worker, gateway or notice check for the token you
   rotated.

## Add a worker issuer

Add a worker issuer for impd on another host. After you rotate geoffcloud's own keys,
[apply the current keys from impd](./workflows.md#rotate-a-credential).

1. On the other host, export the public trust document with `impz identity jwks`. Put it in
   `deploy/boxxy/issuers/<issuer>.json`, using the issuer in the document for the filename. Reserve
   `geoffcloud.json` for the document Pulumi reads from the cloud host.
2. Run `bun run ops:preview` and land the change. After the apply, expect a replacement
   `boxxy-issuers` ConfigMap and a StatefulSet rollout that uses it.
3. Run a worker session from that issuer. Expect boxxy to accept its session and hook calls once the
   broker supplies the worker token and the signed identity for `boxxy.imp.internal`.

## Add a repository

1. Add a git source with `url` and `ref` to the repo list. For a private repo, use a GitHub URL
   without credentials and set the source's `credentialRef.name` to `ATC_GIT_CLONE_TOKEN`.
2. Keep the repo list in a JSON file outside the checkout. Follow the
   [stack config procedure](./workflows.md#change-stack-config) and pass the file on stdin with
   `pulumi config set --stack prod --secret boxxySpawnRepos`. Expect only a `secure:` value for the
   repo list in `infra/Pulumi.prod.yaml`.
3. For a private repo, give the read-only token in `boxxy-github-token` access to the repo. Install
   or refresh the copy on the daemon host, where atc needs the credential before it starts the
   session.

   ```sh
   ATC_GIT_CLONE_CHECK_REPO='<owner>/<repo>' bun scripts/install-atc-git-clone-token.ts
   ```

   Check the installer's output for confirmation of read access from the host. If the installer
   changed the file, get approval and restart `atc-daemon` so it reads the new credential.

4. If `boxxy.github` is enabled, give the boxxy GitHub App access to the repo. If the repo uses the
   review gate, give the noslop App access too. Preview and apply the stack change. Then run an
   item for that repo and check that the workspace contains the cloned repo.

## Connect Pepys

1. Check that Pepys is deployed and that boxxy has access to ingest and the query API. Use the same
   signing item, `boxxy-pepys-signing`, for `PEPYS_BOXXY_SIGNING_SECRET` and
   `BOXXY_PEPYS_SIGNING_SECRET` in each deploy vault.
2. Set `boxxy.pepys.environment` in `infra/Pulumi.prod.yaml` to the deployment environment whose
   events you want in the stage-time report. Preview and apply. Expect a new boxxy pod with the
   Pepys addresses and signing credential.
3. Advance a boxxy item. Check that Pepys receives the item's facts and that boxxy can read the
   Pepys reports.
   See [Event ingest and queries](../architecture/data/event-ingest-and-queries.md#boxxy-facts).

## Turn on the review gate

1. Install the boxxy and noslop GitHub Apps on the repos in `boxxySpawnRepos`. Check that the
   `BOXXY_GITHUB_APP_*` and `NOSLOP_GITHUB_APP_*` references in `.env` resolve in both deploy
   vaults. Enable `boxxy.github` in `infra/Pulumi.prod.yaml` so the gate can read pull request
   changes.
2. Check that impd has the read-only `boxxy-github-token` secret and that `atc-cloud` can grant it.
   If needed, [switch the host](./workflows.md#switch-the-host) so the daemon offers `boxxy-review`
   with the `github-review` profile.
3. Check that the review recipe in the rules checkout selects `boxxy-review`. In the stack's
   `boxxy.spawn` config, restrict the agent to the review phase. Require an agent scoped to that
   phase.

   ```yaml
   agents:
     boxxy-review:
       phases: [review]
   phases:
     review:
       requireScopedAgent: true
   ```

4. Preview and apply. Expect the StatefulSet to roll out with the review policy and both Apps'
   credentials. Run a review round and check that the noslop App posts its check on the pull
   request's head commit.

## Reach the owner listener

1. Start the SSH port forward and leave it running.

   ```sh
   ssh -L 8090:localhost:8090 root@geoffcloud k3s kubectl -n boxxy port-forward svc/boxxy 8090
   ```

2. In another terminal, set `BOXXY_URL=http://localhost:8090` for the boxxy CLI. Use this connection
   for owner commands.

## Turn on the public door

1. Set `boxxy.publicDoor.publicURL` to the HTTPS origin in `infra/Pulumi.prod.yaml`. Set
   `trustForwardedFrom` to `[127.0.0.1]` for the tunnel sidecar. Preview the tunnel, DNS and Access
   changes and get the owner's review.
2. Land the change and [answer the held apply](./prod-apply.md#answer-a-held-run). Check that OAuth
   discovery responds at the public origin and that a call to `/mcp` without a bearer token returns
   `401`.
3. [Reach the owner listener](#reach-the-owner-listener) and run `boxxy auth enroll`. Open the
   returned link, complete the Cloudflare Access sign-in and save the passkey.
4. Register the MCP client's callback with
   `boxxy auth clients add <client_name> --redirect-uri <redirect_uri>`. Configure the client with
   the returned ID and the public `/mcp` URL. Sign in to check that the client can call an owner
   tool.

## Add a service client

1. With the public door running, generate a secret for the client from the prefix `boxxy_svc_` and
   32 random bytes encoded as hex. Keep the secret in the client's vault. Compute the lowercase
   SHA-256 digest of the whole secret.
2. Add the client name and digest under `boxxy.publicDoor.serviceClientDigests` in
   `infra/Pulumi.prod.yaml`. Preview and apply. Expect a new version of the `boxxy-service-tokens`
   ConfigMap and a pod rollout.
3. Request an access token from `/oauth2/token` with the `client_credentials` grant and scope `read`.
   Use HTTP Basic authentication with client ID `service:<client_name>` and the client's secret.
   Send the access token as a bearer token on a read call to `/mcp`. To revoke the client, remove
   its digest and apply. If you remove the field with the final digest, expect the plan guard to
   hold the ConfigMap deletion.

## Send notices to the owner

1. On the owner's PC, grant the daemon principal `service:boxxy-notices` the target `local` in
   `config.json` and restart the daemon. Keep the notice session and its sub-sessions on that
   target.
2. Generate a separate `atcs_` token as in
   [Register boxxy with the atc gateway](#register-boxxy-with-the-atc-gateway). Store it as the
   `credential` of `boxxy-atc-notice-token` in both deploy vaults and reference it as
   `BOXXY_ATC_NOTICE_TOKEN` in `.env`. Preview and apply. Check that the gateway loads the
   message-only client and that boxxy loads the same token.
3. Find the destination session in `atc_sessions_list` through the gateway.
   [Reach the owner listener](#reach-the-owner-listener). Register the session with the full gateway
   ID, then check the registration.

   ```sh
   boxxy notices register '<daemon>.<incarnation>.<id>'
   boxxy notices show
   ```

   Expect the same ID. Owner MCP clients can register and check the ID with `notices_register` and
   `notices_show`.

4. Check that the destination session receives the next hold notice boxxy sends. To send notices
   to another session, register its gateway ID. Boxxy uses that ID on the next send attempt.

## Back up now

1. With the `boxxy-backup` CronJob configured, start a one-off job. Note the job name in the output.

   ```sh
   bun run ops:host -- 'k3s kubectl -n boxxy create job --from=cronjob/boxxy-backup boxxy-backup-manual-$(date +%s)'
   ```

2. Find the snapshot ID that restic logged for the Job. Check that the Job reached `Complete`
   before you use the snapshot.

## Restore from a backup

When you restore a snapshot, you replace the live databases with their saved copies and lose changes
made since the snapshot. If you include the public sign-in database in the restore, you lose changes
to that database too. Get the owner's approval. If you need to keep the current state,
[back up the current store](#back-up-now) before you restore.

1. Pause boxxy deploys and manual backups. Suspend the `boxxy-backup` CronJob and wait for any
   active Job that mounts the store to finish.

   ```sh
   bun run ops:host -- "k3s kubectl -n boxxy patch cronjob/boxxy-backup -p '{\"spec\":{\"suspend\":true}}'"
   ```

2. To list snapshots, set `args: ["ls"]` in a temporary copy of `deploy/boxxy/restore-job.yaml`.
   Submit it and read the logs using the first two commands in step 4. In a separate copy for the
   restore, keep the `restore` argument and set `SNAPSHOT` to the ID you chose.
3. Scale the StatefulSet to zero. Wait for Kubernetes to delete `boxxy-0` before you start the
   restore.

   ```sh
   bun run ops:host -- 'k3s kubectl -n boxxy scale statefulset/boxxy --replicas=0'
   bun run ops:host -- 'k3s kubectl -n boxxy wait --for=delete pod/boxxy-0 --timeout=120s'
   ```

   If the wait reports that it cannot find the pod, check with
   `kubectl get pod boxxy-0 --ignore-not-found` in the `boxxy` namespace. Expect no output.

4. Submit the restore manifest through stdin. Use the returned job name to check the Job's logs
   and status.

   ```sh
   bun run ops:host -- 'k3s kubectl create -f -' < '<restore_manifest>'
   bun run ops:host -- 'k3s kubectl -n boxxy logs -f job/<job_name>'
   bun run ops:host -- 'k3s kubectl -n boxxy wait --for=condition=complete job/<job_name> --timeout=300s'
   ```

   Wait for `Complete`. If the Job fails, keep the server stopped and inspect the logs before you
   retry. A failed copy can leave the volume partly restored.

5. Scale the StatefulSet back to one replica and wait for the rollout. Check the recovered state
   through the owner listener. If the snapshot included the public door database, check sign-in too.
   After those checks, restore the CronJob's previous suspension setting and resume deploys.

   ```sh
   bun run ops:host -- 'k3s kubectl -n boxxy scale statefulset/boxxy --replicas=1'
   bun run ops:host -- 'k3s kubectl -n boxxy rollout status statefulset/boxxy --timeout=300s'
   ```

## Recover a stale rules checkout

1. When `BoxxyRulesStale` fires, check the sidecar's logs for fetch failures.

   ```sh
   bun run ops:host -- 'k3s kubectl -n boxxy logs boxxy-0 -c rules-sync --tail=50'
   ```

2. Fix the fetch failure and confirm the alert clears after a successful sync. If the sidecar has
   stopped fetching, restart the pod in an approved window and check the sync again.
3. Check the active rules commit in `boxxy runner status`. If the fetch succeeds but boxxy still
   uses a different commit, check the server logs for a rejected rules checkout.
