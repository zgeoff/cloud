# Apply changes to production

Preview production changes before merging. If the release holds an apply or stops partway through, recover from the exact revision you reviewed. When you apply by hand, check for drift at the deployed revision before changing production. Check again at the applied revision before moving `deployed/prod`. See [Production Pulumi applies](../architecture/deployment/pulumi-applies.md).

## Preview a change before merging

1. Connect to the tailnet and sign in to 1Password with read access to `cloud`. From the branch checkout with dependencies installed, run:

   ```sh
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

   Expect a refreshed plan for the branch against production.
2. A replacement or deletion can interrupt service or remove data. Check each one and resolve every unexpected operation before merging. Have the owner review any full Tailscale policy diff because Pulumi replaces the whole policy. Expect a plan that matches the intended change.
3. After the merge, [read the push run](#read-a-run). Expect to find the release outcome for a revision that includes your change.

### Change production stack config

1. A secret passed as an argument can reach shell history or process logs. From `infra/`, run `op run --env-file=../.env -- pulumi config set --stack prod <key> <value>` for a public value. For a secret, run `op run --env-file=../.env -- pulumi config set --stack prod --secret <key>` and have the owner enter the value at the prompt. Expect the change in `infra/Pulumi.prod.yaml`.
2. [Preview the branch](#preview-a-change-before-merging) and land the change through a PR. Expect the preview to show the intended effect of the config change.

## Read a run

1. Read the `release` summary in the `Main` push run for the merge. If a later push superseded the run, use the later run that includes the change. Expect the summary to identify the candidate and explain a skip or hold. For a completed apply, verify the tag moved.
2. If the apply was held, [answer the held run](#answer-a-held-run). If it failed, read the first error. Check the [lease holder](#find-the-prod-lease-holder) for a lease error or [identify the writer](#clear-a-stale-pulumi-lock) for a Pulumi lock error. Expect to identify the last completed stage before retrying.
3. A failed apply can leave live changes. If it stopped partway, check whether the remote tag now covers the failed revision. If it does, verify the live deployment at the tagged revision. Otherwise [apply by hand](#apply-by-hand) from the failed revision after accounting for partial changes. If the apply finished and only the final check or tag push failed, reserve the manual apply window and recover the baseline from the run's `Check out the deployed revision` step. Verify zero drift from the applied revision and [advance the tag](#advance-deployedprod). If the tag already moved and `deploy-check` failed, [check nixie live](./nixie.md#check-a-deploy). Expect the tag and the final drift result to identify the deployed revision.
4. Once you fix a transient failure before the apply, run `gh run rerun <run_id> --failed` on the original push run. If the fix changes code, land it through a PR and read the resulting push run. Expect a new release outcome.

## The images an apply ships

1. Check the digest in `infra/Pulumi.prod.yaml` at the revision you will apply. When a change needs a rebuilt image, check the [image pin PR](../architecture/deployment/release-pins.md#published-images). After the push run for the merge, verify the digest at the deployed revision. Expect the deployed revision to pin the rebuilt image's digest.

## Answer a held run

1. Fetch `main` and the remote tag. Compare the tag with the held revision from the release summary. If the tag points to the held revision or a descendant, go to step 3. Expect to know whether the change still needs an apply.
2. A held revision can include earlier changes that never reached production. Review the full refreshed plan through [Apply by hand](#apply-by-hand). To withdraw the change, revert it through a PR and check that push run for any remaining hold. Expect a clean apply and tag move, or a push run for the revert.
3. After the tag covers the held revision, run `gh run rerun <run_id> --failed`. Expect the release to skip the apply.

## Apply by hand

1. Manual applies take no Kubernetes lease. Agree with the owner to pause merges and other manual updates through the tag move. Wait for unfinished `Main` push runs and any active [prod lease](#find-the-prod-lease-holder). Check the host's next `drift-check.timer` run with `systemctl list-timers` and choose a window outside it. Connect to the tailnet and use clean checkouts with dependencies installed and access to `cloud`. Expect a window free of other stack operations.
2. Read the remote baseline with `git ls-remote origin refs/tags/deployed/prod`. Fetch that revision and run `bun run drift` from it. If the tag is missing, use the last verified applied revision. For a verified empty stack, skip the baseline check. Expect zero changes. Record the baseline revision and result. If you find drift or partial changes, account for each difference with the owner before proceeding. Resolve errors and unexplained differences first. See [Resolve production drift](#resolve-production-drift).
3. Preview the held or failed revision, or current `main` for other applies. Verify that it includes the baseline revision. Build the SDK with `bun run sdk:build`, then run `bun run ops:preview -- --refresh --diff`. Check the [image pins](#the-images-an-apply-ships). Expect only the reviewed changes that still need to apply.
4. A policy change can cut off access, and destructive changes can be irreversible. Get the owner's review of any full Tailscale policy diff. Get approval for the exact effect of changes that cost money, delete data or cannot be undone. If the plan replaces imp's tailnet key, use a session with write access to `cloud`. If it creates or replaces Grafana's MCP token, arrange vault access and recovery through [Rotate or recover Grafana's MCP token](./observe.md#rotate-or-recover-grafanas-mcp-token). Expect the go-ahead and credentials for the reviewed plan.
5. The apply can change live resources before it fails. From the checkout you previewed, run `bun run ops:up -- --yes --refresh` with the same resource selection or replacement flags as the preview. Expect a successful apply. On failure, keep the tag in place. Inspect live changes and repeat the baseline check and review before retrying.
6. Run `bun run drift` from the applied revision. Expect zero changes. Record the applied revision and both drift results on the PR or issue. Resolve any remaining drift before moving the tag.
7. [Advance the tag](#advance-deployedprod) or [set the first tag](#set-the-first-deployedprod-tag). Expect the remote tag to resolve to the applied revision.

### Advance `deployed/prod`

1. Moving the tag changes the baseline of the next release. Use the recorded remote tag revision and the applied revision that passed the final drift check.

   ```sh
   git merge-base --is-ancestor <baseline_revision> <applied_revision> &&
     git push --force-with-lease=refs/tags/deployed/prod:<baseline_revision> \
       origin <applied_revision>:refs/tags/deployed/prod
   ```

   Expect `git ls-remote origin refs/tags/deployed/prod` to show the applied revision. If the push fails, recheck the remote tag and reconcile any other release before retrying.

### Set the first `deployed/prod` tag

1. An incorrect first tag can hide an incomplete deploy. Find the last applied revision in the deployment record. Run `bun run drift` from its clean checkout. Expect zero changes before tagging.
2. Run `git push origin <applied_revision>:refs/tags/deployed/prod`. Expect `git ls-remote origin refs/tags/deployed/prod` to show the checked revision.

## Find the prod lease holder

1. Run `bun run ops:host -- 'kubectl -n kube-system get lease cloud-prod-state -o yaml'`. Check `spec.holderIdentity` and the lease times. An expired lease can still name its last holder. If the lease is active, wait for the holder to finish or for expiry. Expect no active holder before proceeding.

## Clear a stale Pulumi lock

1. Identify the writer from the lock error, the `Main` logs and the operators who last wrote state. Verify that its runner or process stopped, even if the run failed or the Kubernetes lease expired. Expect evidence that the writer has stopped.
2. Cancelling a live update can leave production partly applied. Wait for unfinished `Main` push runs and confirm with other operators that no manual update is running. After the owner approves clearing the abandoned lock, run `bun run ops:cancel-prod-lock -- --yes`. Expect the lock to clear.
3. Run `bun run drift` from `deployed/prod`. Expect Pulumi to read the stack. Account for every partial change before you retry. See [the lease and update lock](../architecture/deployment/pulumi-applies.md#the-prod-lease-and-the-pulumi-update-lock).

## Resolve production drift

1. For a host alert, open the journal from the alert or query Loki with `{job="journal", unit="drift-check.service"}`. Expect to find a refresh plan or an error. If the check could not take the lease, [check the holder](#find-the-prod-lease-holder). If Discord delivery failed, read the check result above the delivery error and restore delivery.
2. Run `bun run drift` from a clean checkout of remote `deployed/prod` with dependencies installed and access to `cloud`. Expect a full comparison with deployed code. Use the host plan to check differences against recorded state.
3. A blind refresh can record an unwanted live change as state. Review each difference with the owner. For an unwanted change, reverse it at its source or restore the declared value through [Apply by hand](#apply-by-hand). To keep a change, land matching code through a PR and check its release for a hold. Expect a clean full check after reconciliation.
4. Run `bun run ops:host -- 'systemctl start drift-check.service'`, then read `bun run ops:host -- 'journalctl -u drift-check.service -n 200 --no-pager'`. Expect a fresh `run-host-drift-check: no drift` before closing the alert. If systemd skips the check for missing credentials, [install them](#set-up-host-drift-credentials).

## Set up host drift credentials

1. The state credential and passphrase together can decrypt production state. Have the owner provision the credentials in `cloud` using the item and field names in the installer. Use the prod stack passphrase and the production alert webhook.

   - Grant R2 Object Read only on the state bucket. Use the production backend URL.
   - Grant Cloudflare account read access to tunnels, Access apps and policies, Access organizations, identity providers and groups, Workers scripts, and Workers R2 storage. Grant Zone, DNS and Zone Settings read access only for `geoff.cloud` and `nixwashere.com`. See [Cloudflare API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).
   - Grant Tailscale `policy_file:read`, `auth_keys:read`, `devices:posture_attributes:read` and `devices:core:read`. Leave tags unset. See [Tailscale trust credentials](https://tailscale.com/docs/reference/trust-credentials#scopes).

   Expect all installer references to resolve.
2. From a checkout with vault access, root SSH and the host secrets mount in place, run `bash scripts/install-drift-check-credentials.sh`. Expect the installer to report a root-only file.
3. If the timer is missing, [switch the host](./host-switches.md#prepare-and-switch) from `main`. Expect the timer to appear in `systemctl list-timers drift-check.timer` on the host. Run the host check in [Resolve production drift](#resolve-production-drift) and expect a clean result.
4. Revoking a working credential can stop the check. On rotation, keep the old credential active through installation and a successful host check. For a replaced webhook, verify receipt on the next drift or failure alert before revoking the old webhook.

## Set up the release credentials

1. Give the release account read access only to `cloud-deploy`. Copy the items referenced by `.env` at both `main` and the production baseline with the same item and field names. Expect both revisions' references to resolve through the deploy vault.
2. Restrict the GitHub `release` environment to `main`. Set its `OP_SERVICE_ACCOUNT_TOKEN` secret. Expect the release job to read `cloud-deploy`.
3. If production lacks `tag:cloud-deploy` access, get the owner's policy review and [apply by hand](#apply-by-hand). Create the Tailscale GitHub OpenID Connect credential for `repo:zgeoff/cloud:environment:release` with Auth Keys write access and only `tag:cloud-deploy`. Set the `TS_DEPLOY_CLIENT_ID` and `TS_DEPLOY_AUDIENCE` variables in `release`. Expect the release runner to reach production over the tailnet.
4. Install `zgeoff-cloud-deploy-tag` on this repo with Contents and Workflows write access. Set the `DEPLOY_TAG_APP_CLIENT_ID` and `DEPLOY_TAG_APP_PRIVATE_KEY` secrets in `release`. If the tag is missing, [set it](#set-the-first-deployedprod-tag). Expect the app to advance it on the next successful apply.
5. On the next push that changes Pulumi inputs, [read the release](#read-a-run). Expect the job to authenticate, check drift and report its apply decision.

### Rotate stack credentials

1. Rotating the stack passphrase without migrating state and stack config can make both unreadable. Keep the passphrase until you migrate both. For other credentials read by `.env`, update the matching items in `cloud` and `cloud-deploy`. Expect manual and automated runs to use the same replacement.
2. Preview with replacement provider or state credentials. If the replacement changes a deployed resource, follow [Apply by hand](#apply-by-hand). If it changes an input to the host drift check, reinstall and verify the [host credentials](#set-up-host-drift-credentials). Expect each affected consumer to work before revocation.
3. To rotate the release service account, replace `OP_SERVICE_ACCOUNT_TOKEN` in `release` with a new read-only account's token. Expect a release that needs an apply to read the deploy vault before the owner revokes the old account.

## Rotate the GHCR pull token

1. Reserve the manual apply window and record the clean baseline from steps 1 and 2 of [Apply by hand](#apply-by-hand) before changing either vault. Expect zero changes at the deployed revision.
2. Keep the old token active because k3s still uses it for pulls. Have the owner create an expiring [classic GitHub token](https://github.com/settings/tokens) with only `read:packages` for the account in the `ghcr-pull` item's `username` field. Expect the new token to have read access to the private packages.
3. Replace the `ghcr-pull` item's `credential` in both `cloud` and `cloud-deploy`. Record the expiry in both items. Expect both vaults to hold the replacement.
4. Resume [Apply by hand](#apply-by-hand) at the preview from clean `main`. Proceed only if the plan updates the `ghcr-pull` Secrets in place and makes no other changes. Expect a clean final drift check and a tag at the applied revision.
5. A running pod can use cached images. With root SSH, start a test pod in `atc` using the full private `atcGateway.backupImage` reference from the applied revision.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc run ghcr-pull-check --restart=Never \
     --image="<backup_image_reference>" --image-pull-policy=Always \
     --overrides="{\"apiVersion\":\"v1\",\"spec\":{\"imagePullSecrets\":[{\"name\":\"ghcr-pull\"}]}}" \
     --command -- restic version'
   ```

   Expect `pod/ghcr-pull-check created`.
6. Run `bun run ops:host -- 'k3s kubectl -n atc get pod ghcr-pull-check'`. Expect `Completed`. If the pull fails, use `describe pod` to read events. Keep the old token active and correct the vault entries. If pulls must resume before you can fix the new token, restore the old token in both vaults and reapply the Secrets.
7. Check that the pod is the one you created before deleting it. Run `bun run ops:host -- 'k3s kubectl -n atc delete pod ghcr-pull-check'`. Expect the test pod to be gone. Repeat the pull check if it failed.
8. Revocation cannot be undone. Only after a fresh pull succeeds, have the owner revoke the old token. Expect the replacement to be the only active token from the rotation.

## Find an operator command

Use the `ops:` scripts in [package.json](../../package.json). Pass `--dry-run` first after `--` to see the command and its preflight. Pass host secrets on standard input because Tailscale SSH logs the remote command line. Run the required checks before you [switch the host](./host-switches.md#prepare-and-switch).
