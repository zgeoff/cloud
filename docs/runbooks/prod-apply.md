# Apply changes to production

Preview production changes before merging. The release applies every merged change to a Pulumi
input, deletes and replacements included. It holds a change to the tailnet policy, and a delete or
replacement of an unprotected Kubernetes provider or namespace. Pulumi refuses to delete or replace
a protected one, so the release fails. To make such a change on purpose, follow
[Remove or replace a protected resource](#remove-or-replace-a-protected-resource). The `Host`
workflow switches the host in a run of its own, and the release never waits for its checks. When an
app needs a change to the host, merge the host's change first, and merge the app's once the host
runs it. The Onidel VM is protected too, so a change that replaces it fails the apply.

If the release holds the apply or the apply stops partway, recover from the exact revision you
reviewed. When you apply by hand, check for drift at the deployed revision before changing
production. Check again at the applied revision before moving `deployed/prod`. See
[Production Pulumi applies](../architecture/deployment/pulumi-applies.md).

## Preview a change before merging

1. Run these commands from the branch checkout with dependencies installed. Use `home-pc` on the
   tailnet or another machine with equivalent access to the cloud host's Kubernetes API. Sign in to
   1Password with read access to `cloud-deploy`.

   ```sh
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

   Expect a refreshed plan for the branch against production.

2. A replacement or deletion can interrupt service or remove data. Replacing the protected VM fails
   the apply. Deleting or replacing a protected Kubernetes provider or namespace fails the release
   at its preview. The release holds a deletion or replacement for review only when the resource is
   an unprotected provider or namespace. Check each replacement and deletion, and resolve every
   unexpected operation before merging. If the plan changes the Tailscale policy, the release holds
   the apply, so have the owner review the full diff, because Pulumi replaces the whole policy.
   Expect a plan that matches the intended change.
3. After the merge, [read the push run](#read-a-run). Expect a release outcome for a revision that
   includes your change.

### Change production stack config

1. Have the owner enter secrets at the prompt because command arguments can reach shell history or
   process logs. From `infra/`, run
   `op run --env-file=../.env -- pulumi config set --stack prod <key> <value>` for a public value.
   For a secret, run `op run --env-file=../.env -- pulumi config set --stack prod --secret <key>`
   and wait for the prompt. Expect the change in `infra/Pulumi.prod.yaml`.
2. [Preview the branch](#preview-a-change-before-merging) and land the change through a PR. Expect
   the preview to show the intended effect of the config change.

## Read a run

1. Read the summary of the `release` job in the `Main` push run for the merge. When the merge
   changed the host too, read its `Host` run, as
   [Read a held, failed or skipped switch](#read-a-held-failed-or-skipped-switch) says. If a later
   push superseded the run, use the later run that includes the change. Find the revision considered
   for release and the reason for any skip or hold in the summary. For a completed apply, verify the
   tag moved.
2. If the release held the apply, [answer the held run](#answer-a-held-run). If the release failed,
   read the first error. Check the [lease holder](#find-the-prod-lease-holder) for a lease error or
   [identify the writer](#clear-a-stale-pulumi-lock) for a Pulumi lock error. Identify the last
   completed stage before retrying.
3. A failed apply can leave live changes. If the apply stopped partway, check whether the remote tag
   covers the failed revision. If the tag covers it, verify the live deployment at the tagged
   revision. If the tag does not cover the failed revision, account for partial changes before you
   [apply by hand](#apply-by-hand) from that revision. If the apply finished and only the tag move
   failed, verify zero drift from the applied revision with `bun run drift` and
   [advance the tag](#advance-deployedprod). If the tag already moved and `deploy-check` failed,
   [check nixie live](./nixie.md#check-a-deploy). Use the tag to confirm the deployed revision.
4. Once you fix a transient failure before the apply, run `gh run rerun <run_id> --failed` on the
   original push run. If the fix changes code, land it through a PR and read the resulting push run.
   Expect a new release outcome.

## The images an apply ships

1. Check the digest in `infra/Pulumi.prod.yaml` at the revision you will apply. When a change needs
   a rebuilt image, check the
   [image pin PR](../architecture/deployment/release-pins.md#published-images). After the push run
   for the merge, verify the digest at the deployed revision. Expect the deployed revision to pin
   the rebuilt image's digest.

## Answer a held run

1. The release holds a run for a change to the tailnet policy, or for a delete or replacement of an
   unprotected Kubernetes provider or namespace. Fetch `main` and the remote tag. Compare the tag
   with the held revision from the release summary. If the tag points to the held revision or a
   descendant, go to step 3. If the tag does not cover the held revision, continue to step 2.
2. A held revision can include earlier changes that never reached production. Review the full
   refreshed plan through [Apply by hand](#apply-by-hand). To withdraw the change, revert it through
   a PR and check that push run for any remaining hold. Expect a clean apply and tag move, or a push
   run for the revert.
3. After the tag covers the held revision, run `gh run rerun <run_id> --failed`. Expect the release
   to skip the apply.

## Remove or replace a protected resource

Deleting a namespace deletes its workloads and volume claims, and replacing the Kubernetes provider
replaces every resource under it. Get the owner's approval for the exact effect before you merge.

`createClusterProvider` sets `protect` on the provider, and `createNamespace` sets it on every
namespace. To unprotect one namespace, make `createNamespace` set `protect: false` for that name
alone.

### Delete a protected namespace or provider

Follow these steps to rename a namespace too, because Pulumi treats a new name without an alias as a
delete and a create.

1. Set `protect: false` on that resource alone where the program declares it, and merge. Expect the
   release to apply the merge and leave the resource in place.
2. After that apply, remove the resource in a second pull request. For a rename, declare the
   namespace under its new name in the same pull request. Expect the release to hold the run.
3. [Answer the held run](#answer-a-held-run).

### Replace a protected namespace or provider

Follow these steps when the replacement keeps the resource's Pulumi name, such as when you change
the provider's `clusterIdentifier`.

1. In the pull request that makes the replacing change, set `protect: false` on the resource. A
   replacement of the provider replaces every namespace too, so set it on each of them as well.
2. Merge. Expect the release to hold the run.
3. [Answer the held run](#answer-a-held-run).
4. Once the replacement is applied, set `protect: true` again in a second pull request.

## Read a held, failed or skipped switch

1. Open the `switch-host` job of the merge's `Host` push run, and read its summary. When no commit
   since `deployed/host` touched a host input, the run skips the job. When `nixos-checks` failed,
   the run skips the job too, so fix the check.
2. A held switch fails the job with `held:` and its reason in the log. Expect a red-main item for
   the break that the run starts, or the open item of a break it joins. Each later push checks every
   commit since `deployed/host` again. When the reason is about the change, such as a new disk
   layout or a new kernel, every later push holds until you switch the host by hand. When it is
   about the host, such as SSH access, the hold clears on the next push after you fix it. Do what
   the reason names, then [switch the host by hand](./host-switches.md#switch-a-held-change) when
   the change needs it. After a switch by hand, expect the next push run to switch nothing.
3. A failed switch fails the job. Read the first error in the job's log. When the activation or the
   checks after it failed, the job's summary also shows the switch's last line, which ends with the
   outcome, such as `rolled back to <commit>, which passes the checks`. If the activation unit
   failed, the host recorded the failure, and `HostSwitchFailed` fires once that record stays newer
   than the last passed switch for a minute, so a retry that passes within the minute leaves it
   quiet. Follow [Recover a failed switch](./host-switches.md#recover-a-failed-switch) before you
   rerun the job with `gh run rerun <run_id> --failed`.
4. When the job held with "cannot ssh to" the host's address, it has no access to the host yet.
   Check each step of the [identity set-up](#set-up-the-host-switch-identity), and that the tailnet
   policy change is applied.
5. When a run switched the host but did not move `deployed/host`, the tag stays behind the host.
   Follow step 5 of [Recover a failed switch](./host-switches.md#recover-a-failed-switch).

## Apply by hand

1. Agree with the owner to pause merges and other manual updates through the tag move because a
   manual apply takes no Kubernetes lease. Wait for every unfinished `Main` and `Host` push run to
   finish and for any active [prod lease](#find-the-prod-lease-holder) to clear. Use
   `systemctl list-timers` to check when the host next runs `drift-check.timer`. Choose a window
   that avoids that run. Use clean checkouts and meet the
   [access requirements for a preview](#preview-a-change-before-merging). Expect a window free of
   other stack operations.
2. Find the baseline revision with `git ls-remote origin refs/tags/deployed/prod`. If the tag is
   missing, use the last verified applied revision. For a verified empty stack, skip the baseline
   check. Otherwise fetch the baseline revision and run `bun run drift` from it. Expect zero
   changes. Record the baseline revision and result. If you find drift or partial changes, account
   for each difference with the owner before proceeding. Resolve errors and unexplained differences
   first. See [Resolve production drift](#resolve-production-drift).
3. Preview the held or failed revision, or current `main` for other applies. Verify that it includes
   the baseline revision. Build the SDK with `bun run sdk:build`, then run
   `bun run ops:preview -- --refresh --diff`. Check the [image pins](#the-images-an-apply-ships).
   Expect only the reviewed changes that still need to apply.
4. A policy change can cut off access, and destructive changes can be irreversible. Get the owner's
   review of any full Tailscale policy diff. Get approval for the exact effect of changes that cost
   money, delete data or cannot be undone. If the plan replaces Grafana's `mcp-viewer` service
   account, expect the MCP server's token to stop working during the apply, and mint its replacement
   in step 8. Confirm that you have approval and the credentials for the reviewed plan.
5. The apply can change live resources before it fails. From the checkout you previewed, run
   `bun run ops:up -- --yes --refresh` with the same resource selection or replacement flags as the
   preview. Expect a successful apply. On failure, keep the tag in place. Inspect live changes and
   repeat the baseline check and review before retrying.
6. Run `bun run drift` from the applied revision. Expect zero changes. Record the applied revision
   and both drift results on the PR or issue. Resolve any remaining drift before moving the tag.
7. [Advance the tag](#advance-deployedprod) or [set the first tag](#set-the-first-deployedprod-tag).
   Expect the remote tag to resolve to the applied revision.
8. If the apply replaced Grafana's `mcp-viewer` service account, mint a token on the replacement
   account and apply again through
   [Rotate or recover Grafana's MCP token](./observe.md#rotate-or-recover-grafanas-mcp-token).
   Expect a Grafana query through the MCP server to succeed.

### Advance `deployed/prod`

1. Use the recorded remote tag revision and the applied revision that passed the final drift check.
   The next release uses the applied revision as its baseline after you move the tag.

   ```sh
   git merge-base --is-ancestor <baseline_revision> <applied_revision> &&
     git push --force-with-lease=refs/tags/deployed/prod:<baseline_revision> \
       origin <applied_revision>:refs/tags/deployed/prod
   ```

   Expect `git ls-remote origin refs/tags/deployed/prod` to show the applied revision. If the push
   fails, recheck the remote tag and reconcile any other release before retrying.

### Set the first `deployed/prod` tag

1. An incorrect first tag can hide an incomplete deploy. Find the last applied revision in the
   deployment record. Run `bun run drift` from its clean checkout. Expect zero changes before
   tagging.
2. Run `git push origin <applied_revision>:refs/tags/deployed/prod`. Expect
   `git ls-remote origin refs/tags/deployed/prod` to show the checked revision.

## Find the prod lease holder

1. Run `bun run ops:host -- 'kubectl -n kube-system get lease cloud-prod-state -o yaml'`. Check
   `spec.holderIdentity` and the lease times. You can still see the last holder on an expired lease.
   If the lease is active, wait for the holder to finish or for expiry. Expect no active holder
   before proceeding.

## Clear a stale Pulumi lock

1. Identify the writer from the lock error, the `Main` logs and the operators who last wrote state.
   Verify that the writer's runner or process has stopped. Check even if the run failed or the
   Kubernetes lease expired.
2. Cancelling a live update can leave production partly applied. Wait for unfinished `Main` push
   runs and confirm with other operators that no manual update is running. After the owner approves
   clearing the abandoned lock, run `bun run ops:cancel-prod-lock -- --yes`. Expect the lock to
   clear.
3. Run `bun run drift` from `deployed/prod`. Expect Pulumi to read the stack. Account for every
   partial change before you retry. See
   [the lease and update lock](../architecture/deployment/pulumi-applies.md#the-prod-lease-and-the-pulumi-update-lock).

## Resolve production drift

1. When `HostDriftFound` or `HostDriftCheckFailed` fires, query Loki with
   `{job="journal", unit="drift-check.service"}`. Expect to find a refresh plan or an error. If the
   check could not take the lease, [check the holder](#find-the-prod-lease-holder).
2. Run `bun run drift` from a clean checkout of remote `deployed/prod` with dependencies installed
   and access to `cloud`. Expect a full comparison with deployed code. Use the host plan to check
   differences against recorded state.
3. Review each difference with the owner because a refresh can record an unwanted live change as
   state. The next release applies the code's state over the live state, so it undoes each live
   change that the code doesn't match. For an unwanted change, reverse it at its source or restore
   the declared value through [Apply by hand](#apply-by-hand). To keep a change, land matching code
   through a PR before the next release, and read its release. Expect a clean full check after
   reconciliation.
4. Start the check with `bun run ops:host -- 'systemctl start drift-check.service'`. Read its
   journal with `bun run ops:host -- 'journalctl -u drift-check.service -n 200 --no-pager'`. Expect
   a fresh `run-host-drift-check: no drift` before closing the alert. If systemd skips the check for
   missing credentials, [install them](#set-up-host-drift-credentials).

## Set up host drift credentials

1. Anyone with both the state credential and passphrase can decrypt production state. Have the owner
   provision the credentials under the installer's item and field names, in `cloud` except the prod
   stack passphrase and the production alert webhook, which stay in `cloud-deploy`.

   - Grant R2 Object Read only on the state bucket. Use the production backend URL.
   - Grant Cloudflare account read access to tunnels, Access apps and policies, Access
     organizations, identity providers and groups, Workers scripts, and Workers R2 storage. Grant
     Zone, DNS and Zone Settings read access only for `geoff.cloud` and `nixwashere.com`. See
     [Cloudflare API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).
   - Grant Tailscale `policy_file:read`, `auth_keys:read`, `devices:posture_attributes:read` and
     `devices:core:read`. Leave tags unset. See
     [Tailscale trust credentials](https://tailscale.com/docs/reference/trust-credentials#scopes).

   Expect all installer references to resolve.

2. Get vault access and root SSH, and check that the host secrets mount is in place. From the
   checkout, run `bun scripts/install-drift-check-credentials.ts`. Expect the installer to report a
   root-only file.
3. If the timer is missing, [switch the host](./host-switches.md#prepare-and-switch) from `main`.
   Expect the timer to appear in `systemctl list-timers drift-check.timer` on the host. Run the host
   check in [Resolve production drift](#resolve-production-drift) and expect a clean result.
4. When you rotate a credential, keep the old one active until you install the replacement and the
   host check passes, because revoking a working credential can stop the check. For a replaced
   webhook, verify receipt on the next drift or failure alert before revoking the old webhook.

## Set up the release credentials

1. Give the release account read access only to `cloud-deploy`. Check that each item reference in
   `.env` at `main` and at the production baseline names `cloud-deploy`, and that the vault holds
   the item and field. Expect the references from both revisions to resolve. `cloud-deploy` holds
   the 1Password Connect token and credentials, so the release account can also reach the `imp`
   vault read-only through them.
2. Restrict the GitHub `release` environment to `main`. Set its `OP_SERVICE_ACCOUNT_TOKEN` secret.
   Expect the release job to read `cloud-deploy`.
3. If production lacks `tag:cloud-deploy` access, get the owner's policy review and
   [apply by hand](#apply-by-hand). Create the Tailscale GitHub OpenID Connect credential for
   `repo:zgeoff@3013783/cloud@1401220477:environment:release` with Auth Keys write access and only
   `tag:cloud-deploy`. Set the `TS_DEPLOY_CLIENT_ID` and `TS_DEPLOY_AUDIENCE` variables in
   `release`. Expect the release runner to reach production over the tailnet.
4. Install `zgeoff-cloud-deploy-tag` on this repo with Contents and Workflows write access. Set the
   `DEPLOY_TAG_APP_CLIENT_ID` and `DEPLOY_TAG_APP_PRIVATE_KEY` secrets in `release`. If the tag is
   missing, [set it](#set-the-first-deployedprod-tag). Expect the app to advance it on the next
   successful apply.
5. Create the GitHub environment `release-check`, and restrict it to `main`. Install the release
   check app on this repo with Contents and Pull requests write access. Set the
   `RELEASE_CHECK_APP_CLIENT_ID` and `RELEASE_CHECK_APP_PRIVATE_KEY` secrets in both `release` and
   `release-check`. Never set them as repository secrets, because a workflow on any branch can read
   those, and a pull request that this app opens can merge and deploy without a review. Expect the
   next `release check` run that finds a newer release to open its pull request.
6. On the next push that changes Pulumi inputs, [read the release](#read-a-run). Expect the job to
   authenticate and report its apply decision.

### Rotate stack credentials

1. Keep the stack passphrase until you migrate state and stack config, because rotating it before
   then can make both unreadable. For any [home impd secret](./home-server.md#rotate-a-home-secret),
   including the GitHub and Linear agent tokens, prepare its first rotation before changing the
   vault item. For either impd provider token,
   [rotate with overlapping tokens](./home-server.md#give-pulumi-access). For other credentials read
   by `.env`, update the matching items in `cloud-deploy`. Expect manual and automated runs to use
   the same replacement.
2. Preview with replacement provider or state credentials. If the replacement changes a deployed
   resource, follow [Apply by hand](#apply-by-hand). If it changes an input to the host drift check,
   reinstall and verify the [host credentials](#set-up-host-drift-credentials). Expect each affected
   consumer to work before revocation.
3. To rotate the release service account, replace `OP_SERVICE_ACCOUNT_TOKEN` in `release` with a new
   read-only account's token. Expect a release that needs an apply to read the deploy vault before
   the owner revokes the old account.

## Set up the host-switch identity

Do these in order, so the job never runs before its access exists. Rebuild the identity this way
after you lose the environment or the Tailscale credential.

1. Get the owner's review of the tailnet policy change that adds `tag:cloud-host-switch`, and
   [apply it by hand](#apply-by-hand), because the release holds a change to the policy. Expect that
   tag to be the only tag that may SSH to `tag:cloud` and `tag:cloud-home`, as root, and the
   `tag:cloud-deploy` tag to have no SSH.
2. Create the GitHub environment `host-switch`, and restrict it to the branch `main`. Only the
   `switch-host` and `switch-home` jobs use it. Check the rule with
   `gh api repos/zgeoff/cloud/environments/host-switch/deployment-branch-policies --jq '[.branch_policies[] | {name,type}]'`.
   Expect one rule, `{"name":"main","type":"branch"}`.
3. Create the Tailscale GitHub OpenID Connect credential with Auth Keys write access and only
   `tag:cloud-host-switch`. Set its subject to
   `repo:zgeoff@3013783/cloud@1401220477:environment:host-switch`, with the owner and repo IDs that
   the repo's subjects carry (check them with
   `gh api repos/zgeoff/cloud/actions/oidc/customization/sub`), and add the claims `ref` =
   `refs/heads/main`, `event_name` = `push` and `workflow_ref` =
   `zgeoff/cloud/.github/workflows/host.yml@refs/heads/main`. Expect a token from any other branch,
   event or workflow to fail the exchange.
4. [Switch the host by hand](./host-switches.md#prepare-and-switch) once from `main`, so the host
   runs the unit that records a failed activation. Then run
   `bun run ops:host -- 'systemctl show -p LoadState switch-geoffcloud-alert.service' < /dev/null`.
   Expect `LoadState=loaded`. Until it is loaded, a failed activation leaves no record for
   `HostSwitchFailed`, and the unattended switch still goes ahead.
5. In `host-switch`, set the `DEPLOY_TAG_APP_CLIENT_ID` and `DEPLOY_TAG_APP_PRIVATE_KEY` secrets,
   the same as those of `release`, which move `deployed/host`. Set no `OP_SERVICE_ACCOUNT_TOKEN` in
   `host-switch`, because the job reads no 1Password vault.
6. In `host-switch`, set the `TS_SWITCH_CLIENT_ID` and `TS_SWITCH_AUDIENCE` variables. Expect the
   next `switch-host` job to join the tailnet.
7. On the next push that touches a host input, [read the run](#read-a-run). Expect the `switch-host`
   job of the `Host` run to switch the host and move `deployed/host`.

## Rotate the GHCR pull token

1. Reserve a window for the manual apply and record the clean baseline from steps 1 and 2 of
   [Apply by hand](#apply-by-hand) before changing the vault. Expect zero changes at the deployed
   revision.
2. Keep the old token active because k3s still uses it for pulls. Have the owner create an expiring
   [classic GitHub token](https://github.com/settings/tokens) with only `read:packages` for the
   account in the `ghcr-pull` item's `username` field. Expect the new token to have read access to
   the private packages.
3. Replace the `ghcr-pull` item's `credential` in `cloud-deploy`. Record the expiry in the item.
   Expect the item to hold the replacement.
4. Resume [Apply by hand](#apply-by-hand) at the preview step from a clean checkout of `main`.
   Proceed only if the plan updates the `ghcr-pull` Secrets in place and makes no other changes.
   Expect a clean final drift check and a tag at the applied revision.
5. To test a fresh pull, start a test pod in `atc` over root SSH because a running pod can use
   cached images. Use the full private `atcGateway.backupImage` reference from the applied revision.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc run ghcr-pull-check --restart=Never \
     --image="<backup_image_reference>" --image-pull-policy=Always \
     --overrides="{\"apiVersion\":\"v1\",\"spec\":{\"imagePullSecrets\":[{\"name\":\"ghcr-pull\"}]}}" \
     --command -- restic version'
   ```

   Expect `pod/ghcr-pull-check created`.

6. Run `bun run ops:host -- 'k3s kubectl -n atc get pod ghcr-pull-check'`. Expect `Completed`. If
   the pull fails, read the events with `describe pod`. Keep the old token active while you correct
   the vault entries. If pulls must resume before you can fix the new token, restore the old token
   in `cloud-deploy` and reapply the Secrets.
7. Check that the pod is the one you created before deleting it. Run
   `bun run ops:host -- 'k3s kubectl -n atc delete pod ghcr-pull-check'`. Expect the test pod to be
   gone. Repeat the pull check if it failed.
8. Revocation cannot be undone. Have the owner revoke the old token only after a fresh pull
   succeeds. Expect the replacement to be the only active token from the rotation.

## Find an operator command

Use the `ops:` scripts in [package.json](../../package.json). Put `--dry-run` immediately after `--`
to see the command and its preflight. See [the operator script](../../scripts/ops.ts). Pass host
secrets on standard input because Tailscale SSH logs the remote command line.

Trust the host's key under its tailnet address once per machine, because the scripts reach the host
by the address in `packages/topology/constants.json` and most never prompt for an unknown key. Run
`ssh root@<geoffcloud_tailnet_address> true`, and accept the key only when its fingerprint matches
the one that `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` prints in the server's remote
console, in the OVH control panel. See the prerequisites for
[host switches and branch checks](./host-switches.md#prepare-and-switch) and
[nixie verification](./nixie.md#check-a-deploy).
