# Apply changes to production

Preview infrastructure changes before you merge. After the merge, check the `release` job in the
`Main` push run. If the guard holds an apply, review the exact revision from the job summary before
applying it by hand. A manual apply changes live resources. If a revision is deployed, check for
drift before applying. After every apply, check for drift and update `deployed/prod` only if the
check passes. See [Production Pulumi applies](../architecture/deployment/pulumi-applies.md) for how
the release works.

## Preview a change before merging

1. Install the checkout's dependencies, connect to the tailnet, and sign in to 1Password with read
   access to the `cloud` vault. Build the SDK and preview the change from your branch.

   ```bash
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

2. Compare the plan with your intended changes. Check every replacement and deletion before you
   merge. If the plan changes the Tailscale policy, ask the owner to review the full policy diff
   because Pulumi writes the whole policy.
3. After the merge, [read the push run](#read-a-run) and link to the run on the PR so reviewers can
   find the result and both drift checks.

## Read a run

1. Open the `Main` push run for the merge. If a newer push replaced the waiting run, open the run
   for the newer commit that includes your change.

   ```bash
   gh run list --workflow main.yml --branch main --event push --limit 5
   gh run view <run_id> --log
   ```

2. Read the `release` summary. To confirm that the apply and both drift checks completed, check
   whether the job moved the tag. If the job skipped the apply, check whether the tag covered the
   revision before the run or whether the revision and the tagged commit had the same Pulumi inputs.
   If the guard held the plan, [answer the held run](#answer-a-held-run).
3. If `release` failed, read the first failed step before retrying. If the job could not take the
   Kubernetes lease, [check the lease holder](./drift-check.md#respond-to-a-discord-alert) and wait
   for the lease to clear. If Pulumi reports a stale update lock,
   [check who owns the update](#clear-a-stale-pulumi-lock). If the apply started, check the live
   resources before retrying. A failed apply can leave some changes in place. If only the tag move
   failed, find the baseline in `Check out the deployed revision`. Verify zero drift from the
   applied revision before you [advance the tag](#advance-deployedprod).
4. If the nixie sandbox image job blocked the apply, follow
   [nixie's failure procedure](./nixie.md#failures). If `deploy-check` failed after the tag moved,
   read the API and doctor output in `release` and run
   [nixie's deploy checks](./nixie.md#check-a-deploy). Record the live results on the PR. A rerun of
   the deployed revision skips the apply and its nixie checks.
5. After fixing a transient failure in `release`, rerun the failed jobs of the original push run. A
   workflow dispatch cannot apply to production. If the fix needs a code change, land it through a
   PR and read the resulting push run.

   ```bash
   gh run rerun <run_id> --failed
   ```

## The images an apply ships

When a change needs a rebuilt image, check the digest in the image pin PR. After that PR merges,
[read its push run](#read-a-run) and verify that the applied revision pins the expected digest in
`infra/Pulumi.prod.yaml`. Before a manual apply, check the pins in the exact revision you plan to
apply. See [Published images](../architecture/deployment/release-pins.md#published-images).

## Answer a held run

1. Copy the revision from the run summary and check why the guard held the apply. Fetch current
   `main` and `deployed/prod`. If the tag points to the held revision or a descendant, skip to
   step 3. If you decide to withdraw the change, revert it through a PR and read the revert's push
   run for any remaining hold.
2. To apply the change, use a clean checkout of the held revision and follow
   [Apply by hand](#apply-by-hand). Review the whole refreshed preview, including any changes from
   earlier runs that are still undeployed.
3. Once the tag covers the held revision, rerun the failed jobs with
   `gh run rerun <run_id> --failed`. Expect the `release` job to skip the apply because the tag
   covers the revision. If you need to switch the host while the apply is held, follow
   [Check the host before a switch](./workflows.md#check-the-host-before-a-switch).

## Apply by hand

1. Wait for unfinished `Main` push runs to complete. The apply command checks GitHub. Coordinate
   with the owner to pause merges and other manual applies until you update the tag. Connect to the
   tailnet. Use clean checkouts with dependencies installed and a 1Password session with access to
   `cloud`.
2. For the first apply to an empty stack, skip to step 3. Otherwise, check for drift from a clean
   checkout of the fetched `deployed/prod` revision. If the tag is missing, use the last manually
   applied revision. Record the revision and result.

   ```bash
   bun run drift
   ```

   Expect zero changes. If the check reports differences, account for each one with the owner before
   proceeding. See [Answer drift](./drift-check.md#answer-drift).

3. Check out the held revision, or current `main` for other manual applies. If you recorded a
   baseline, verify that your checkout is at that revision or one of its descendants. Build the SDK
   and preview against live resources.

   ```bash
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

   Proceed only when every change matches the intended, reviewed plan. Get the owner's review of any
   Tailscale policy diff. Get approval for the exact effect of an action that costs money, deletes
   data or cannot be undone.

4. If the plan replaces imp's tailnet key, use a 1Password session that can write to `cloud`. If the
   plan creates or replaces Grafana's MCP token, set `GRAFANA_MCP_OP_TOKEN` with write access to the
   `agents` vault so Pulumi can copy the token during the apply. See
   [Rotate a credential](./workflows.md#rotate-a-credential) if an apply skipped the copy.
5. The apply writes Pulumi state and changes live resources. Apply from the checkout you previewed.

   ```bash
   bun run ops:up -- --yes --refresh
   ```

   If the apply fails, inspect live state and preview again before retrying.

6. Run `bun run drift` from the applied revision. Expect zero changes. Record the applied revision
   and each drift result on the PR or issue. Resolve any drift before moving the tag.
7. If the tag exists, [advance it](#advance-deployedprod). For the first tag, follow
   [Set deployed/prod once](#set-deployedprod-once).

### Advance deployed/prod

To set the baseline for the next release, use the baseline revision you recorded before the apply
and the applied revision that passed the second drift check. Git rejects the move if another writer
advanced the tag in the meantime.

```bash
git merge-base --is-ancestor <baseline_revision> <applied_revision> &&
  git push --force-with-lease=refs/tags/deployed/prod:<baseline_revision> \
    origin <applied_revision>:refs/tags/deployed/prod
```

Confirm that `git ls-remote origin refs/tags/deployed/prod` shows the applied revision.

## Clear a stale Pulumi lock

1. Identify the writer from the Pulumi lock error, the `Main` run logs, and the operator who last
   ran a manual refresh or apply. Check that the runner or local process has stopped, even if the
   run failed or the Kubernetes lease expired.
2. Wait for every unfinished `Main` push run. Check with other operators for manual updates. Cancel
   only after you confirm the writer has stopped. Cancelling a live update can leave production
   partly applied.

   ```bash
   bun run ops:cancel-prod-lock -- --yes
   ```

3. Run the baseline drift check from `deployed/prod`. Expect Pulumi to read the stack. Account for
   any partial changes before you retry the original push run or [apply by hand](#apply-by-hand).
   See
   [The prod lease and the Pulumi update lock](../architecture/deployment/pulumi-applies.md#the-prod-lease-and-the-pulumi-update-lock).

## Set up the job

1. In 1Password, create the `cloud-deploy` vault. Copy the items referenced by `.env` on `main` and
   at the production baseline. Use the same item and field names. Create a service account with read
   access to only that vault.
2. In GitHub, create the `release` environment and restrict it to `main`. Store the service account
   token in the `OP_SERVICE_ACCOUNT_TOKEN` secret so the runner can read credentials in
   `cloud-deploy`.
3. If production lacks the `tag:cloud-deploy` policy, have the owner review the diff and
   [apply it by hand](#apply-by-hand) so the runner can reach the services it calls.
4. In [Tailscale trust credentials](https://console.tailscale.com/admin/settings/trust-credentials),
   create a GitHub OpenID Connect credential for subject `repo:zgeoff/cloud:environment:release`.
   Limit its scope to Auth Keys write access and its tags to `tag:cloud-deploy`. Set
   `TS_DEPLOY_CLIENT_ID` and `TS_DEPLOY_AUDIENCE` in the `release` environment so the runner can
   join the tailnet.
5. Install the deploy tag GitHub App, `zgeoff-cloud-deploy-tag`, on this repo with Contents and
   Workflows write access. Set the `release` secrets `DEPLOY_TAG_APP_CLIENT_ID` and
   `DEPLOY_TAG_APP_PRIVATE_KEY` so the runner can use the app to advance the tag after a clean
   apply.
6. If the tag is missing, [set it](#set-deployedprod-once) before relying on the job. On the next
   push that changes Pulumi inputs, [read the run](#read-a-run) to verify the setup.

## Set deployed/prod once

1. Find the last manually applied revision and its drift results in the PR or issue. From a clean
   checkout of that revision, run `bun run drift`. Expect zero changes. If the check finds changes,
   [investigate the drift](./drift-check.md#answer-drift) and verify the live revision before
   tagging.
2. Push a lightweight tag to set the production baseline for the next release.

   ```bash
   git tag deployed/prod <applied_revision> &&
     git push origin refs/tags/deployed/prod
   ```

   Confirm that `git ls-remote origin refs/tags/deployed/prod` shows the checked revision.

## Rotate the job's credentials

1. When you rotate an item referenced by `.env`, update the matching items in `cloud` and
   `cloud-deploy`. The next manual apply reads `cloud`, and the next automated apply reads
   `cloud-deploy`.
2. To rotate the deploy service account token, create a replacement read-only account and update
   `OP_SERVICE_ACCOUNT_TOKEN` in the `release` environment. Verify that a release that needs an
   apply can read the deploy vault, then revoke the old account.

## Find an operator command

Use the `bun run ops:<verb>` entry points in [package.json](../../package.json). Pass `--dry-run` as
the first argument after `--` to print the command and any preflight check. For host switches and
workflow checks, see [Workflows](./workflows.md). For the other procedures, see
[Pin a target to one image](./agent-image.md#pin-a-target-to-one-image) and
[Renew the prod check's kubeconfig](./nixie.md#renew-the-prod-checks-kubeconfig).

With `bun run ops:host`, pass any secret on standard input. Tailscale SSH logs the remote command
line, and Alloy ships that log to Loki.
