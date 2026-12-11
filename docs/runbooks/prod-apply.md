# The prod apply job

The `release` job of the `Main` workflow applies each merged change to a Pulumi input once CI passes
on `main`, unless its guard holds the plan for a person.
[The plan guard](../architecture/deployment/pulumi-applies.md#the-plan-guard) describes how it
decides, what the guard holds, and why. Use this runbook to set the job up, read a run, and answer a
held one.

**CAUTION:** An apply changes the live estate. Read every held plan in full before you apply it.

## What holds what

| Where                                         | Holds                                                                                                                                                                                  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the 1Password vault `cloud-deploy`            | a copy of each item `.env` references, under the same item and field names                                                                                                             |
| a 1Password service account                   | read access to `cloud-deploy` only                                                                                                                                                     |
| the GitHub environment `release`              | the branch policy `main`; the secret `OP_SERVICE_ACCOUNT_TOKEN`, the account's token                                                                                                   |
| the `release` environment's variables         | `TS_DEPLOY_CLIENT_ID` and `TS_DEPLOY_AUDIENCE`, the federated identity's two values                                                                                                    |
| a Tailscale federated identity (made by hand) | scope Auth Keys (write), tag `tag:cloud-deploy`, trusted for the `release` environment                                                                                                 |
| the tailnet policy (Pulumi)                   | the tag `tag:cloud-deploy`, owned by admins and itself; its grants, to k3s's API, Grafana and impd                                                                                     |
| the GitHub App `zgeoff-cloud-deploy-tag`      | contents and workflows write, plus the read access to repository metadata that every App has; its `DEPLOY_TAG_APP_CLIENT_ID` and `DEPLOY_TAG_APP_PRIVATE_KEY` are secrets of `release` |
| the tag `deployed/prod`                       | the last revision applied, lightweight, set once by hand in step 6, then moved by the job, as the App, after it passes, and by each apply by hand                                      |

## Set up the job

Do these once, in order. Steps 1 to 3 need no change to the repo.

1. In 1Password, create the vault `cloud-deploy`. Copy into it each item that `.env` references,
   with the same item name and field names. List them with:

   ```bash
   grep -o 'op://cloud/[^/]*' .env | sort -u
   ```

   Put nothing else in the vault.

2. Create a service account with read access to `cloud-deploy` and no other vault. In GitHub, create
   the environment `release` under the repo's settings. Limit its deployment branches to `main`, and
   add the account's token as the environment secret `OP_SERVICE_ACCOUNT_TOKEN`. Never paste the
   token into a terminal command line.
3. Apply the tailnet policy that adds `tag:cloud-deploy`, by hand, as
   [workflows](./workflows.md#apply-by-hand) describes. Have the owner review its policy diff first.
4. In the Tailscale admin console's
   [trust credentials](https://console.tailscale.com/admin/settings/trust-credentials), add a
   credential of type OpenID Connect: issuer GitHub, subject
   `repo:<owner>/<repo>:environment:release` for this repo, scope Auth Keys (write) only, tag
   `tag:cloud-deploy` only. Add its client ID and audience to the `release` environment as the
   variables `TS_DEPLOY_CLIENT_ID` and `TS_DEPLOY_AUDIENCE`.
5. Install the GitHub App `zgeoff-cloud-deploy-tag` on this repo, and add its client ID and private
   key to the `release` environment as the secrets `DEPLOY_TAG_APP_CLIENT_ID` and
   `DEPLOY_TAG_APP_PRIVATE_KEY`. Without them the job applies, then fails to move the tag.
6. [Set `deployed/prod`](#set-deployedprod-once) at the last revision applied by hand.

The next push to `main` that changes a Pulumi input runs the whole job. Until step 6, every run
fails at its decision with `fatal: Needed a single revision`.

## The images an apply ships

An apply, by the job or by hand, ships the images that `infra/Pulumi.prod.yaml` pins, and nothing
else. The `store-images` job of a push run pushes the files, pepys and boxxy images the run tested.
When an image's own inputs changed since the commit in its pin, the `pin-atc-gateway-images` job
opens or updates the pull request `release-check/cloud-images`, which pins the new tags and digests.
The `release-bump-merge` workflow merges it once its checks pass, and the push run of that merge
applies it. A push that changes none of an image's inputs opens no pull request.

The job never moves a pin on its own, so a by-hand apply ships the same images as the job's next run
and rolls nothing back.

## Set deployed/prod once

The job needs a baseline before its first run: the last revision anyone applied. After that, the job
moves the tag, and so does each [apply by hand](./workflows.md#apply-by-hand).

1. Find the revision of the last apply by hand, with its drift results, on that apply's PR or issue.
2. From a clean checkout of that revision, check that it is still the live state:

   ```bash
   bun run drift
   ```

   Expect exit 0. On any change, find the revision that matches the live state, or apply by hand
   first.

3. Set and push the tag. Keep it lightweight, with no `-a` or `-m`, because the job moves it as a
   plain commit reference:

   ```bash
   git tag deployed/prod <revision>
   git push origin refs/tags/deployed/prod
   ```

## Read a run

```bash
gh run list --workflow main.yml --event push --limit 5
gh run view <run_id> --log
```

Each run's name holds the commit it decides on. Read the commit there, not in the run's head commit:
a push run's head commit is the merge it ran for.

A run that applied ends its summary with `deployed/prod moved to <revision>.`, and its log shows
both drift checks. Link the run on the PR or issue as the record of the apply. A run whose decision
printed
`No commit after deployed/prod at <commit> up to <revision> changes a Pulumi input, so nothing applied.`
changed nothing, and so did a run whose decision printed
`deployed/prod at <commit> already holds every Pulumi input of <revision>, so nothing applied.`
after it waited behind a newer commit's apply.

A run that has work holds the prod lock from its first drift check to its last step, so it never
applies while the scheduled drift check reads the state
([The prod lease and the Pulumi update lock](../architecture/deployment/pulumi-applies.md#the-prod-lease-and-the-pulumi-update-lock)). While the check
holds the lock, the step `Take the prod lock` logs
`hold-prod-lock: drift-check <invocation_id> holds the prod lock until <time>; asking again in 30s`
and waits. A run whose check never released the lock fails that step with
`hold-prod-lock: drift-check <invocation_id> still holds the prod lock after 3300s` and posts
`The prod apply failed`. To see the holder, follow [the drift check runbook](./drift-check.md).
Dispatch the run again once the check ends.

A run that applied and whose `check` job failed posts
`The prod apply passed, but a check of nixie after it failed`. The `check` job's step
`Require nixie's checks` prints an `::error::` line for each of the two checks below, the API check
and the doctor, that failed.

The `release` job's step `Check nixie's API` logs a `check-nixie-api:` line for each call that nixie
answered with anything other than `401 UNAUTHORIZED`, or a `run-nixie-api-check:` line when nixie's
rollout did not finish or `kubectl proxy` did not start. A 404 with no error that nixie's contract
defines means the release dropped or renamed a procedure that the check calls, so vendor the
release's contract as [nixie's runbook](./nixie.md) describes. A 401 with no such error comes from
the k3s API server, not nixie, so check the deploy kubeconfig. Never send nixie a call by hand to
reproduce the failure.

The `release` job's step `Check nixie with its doctor` runs `bun verify doctor --target prod` from a
checkout of the nixie release that the applied commit pins, as the `nixie-verify` account
([the prod check's access](../architecture/network/identity-and-credentials.md#owner-and-service-access)). The install
and the doctor run in a container built from `images/nixie-doctor`, whose Bun must match the
release's `.bun-version`. The container finds the k3s API's host name in its `/etc/hosts`, at the
address the runner's resolver gave, because a DNS lookup inside the container can reach the cloud's
resolver, which knows no tailnet name. The step logs that address, then each doctor check as a JSON
line, then the doctor's verdict:

- `prod-version` failed: the pod runs another release than the pin, or its rollout has not finished.
  The message names both versions.
- `prod-health` failed: nixie reports itself degraded or unready, and the message names each part
  that fails.
- `prod-errors` failed: nixie logged an error line in the last hour. The message names each event.
- A `run-nixie-doctor-check:` line with no doctor output: the checkout of the release's tag, the
  container's build or start, the lookup of the API's host name, the install, or the token mint
  failed, and the line gives the step and its error. When the line says the release wants another
  Bun, move the Bun image and its digest in `images/nixie-doctor/Dockerfile` to that version.

Read the cause in nixie's own logs, as [nixie's runbook](./nixie.md#failures) describes. To check
again by hand, run the prod check of nixie's verify skill with the kubeconfig in vault `nixie`.

A run that applies a new nixie image runs the Job that adds the release's sandbox images to impd
before it rolls nixie
([sandbox images before a roll](../architecture/deployment/guest-images.md#nixie-sandbox-images)).
The step `Apply` shows `run-sandbox-image-job: started job.batch/<job_name>`, the Job's `added` and
`held` lines, and `run-sandbox-image-job: job.batch/<job_name> added nixie's sandbox images` before
the update of `kubernetes:apps/v1:StatefulSet nixie`. When the Job fails, the step logs
`run-sandbox-image-job: job.batch/<job_name> failed (<reason>), so nixie's sandbox images are not all in impd and nixie does not roll`,
the apply fails with nixie still on its old release, and the run posts `The prod apply failed`. Fix
the cause given in the Job's log, as [nixie's runbook](./nixie.md#failures) describes, then the run
again.

A run whose `release` job ended cancelled before its first step found the queue full: GitHub keeps
at most 100 waiting runs and cancels any more. It still posts `The prod apply failed` to Discord.
Check that a newer run applied, because its apply covers every change of the cancelled one.

A run that someone cancelled, or that hit the job's time limit, during its refresh or apply clears
the lock that step left on the prod stack's state. The step `Cancel this run's Pulumi update` runs
`pulumi cancel` only while the run still holds the prod lock, then the run releases the prod lock.
When the step logs
`cancel-deploy-prod-update: the job does not hold the prod lock, so it leaves the Pulumi lock to its holder`,
or a runner died and ran no step at all, the next run fails on `the stack is currently locked`.
Clear that lock with `bun run ops:cancel-prod-lock`, after you check its preconditions in
[the operator verbs](./ops.md#bun-run-opscancel-prod-lock).

## Answer a held run

A held run fails at the `release` job's last step, `Fail the held run`, so its commit shows a red X
while prod is behind main. The step `Decide the outcome` prints
`The guard held the apply. To apply this plan, apply revision <revision> by hand: docs/runbooks/workflows.md#apply-by-hand.`
as a notice. Discord shows `The prod apply is held for a manual apply`, and the run's summary lists
each reason. The next push's run starts once the held run ends.

A host switch counts only a green `Main` run, so a held run does not cover its commit. When a
runbook has you switch the host before you apply the held plan, wait for a nightly run that covers
the commit, which applies nothing, and switch once it passes. Until a push run passes again, each
push run picks its slow tests from the changes since the last green push run, so it can rerun tests
that passed.

1. Read the held plan. Run a preview from a clean checkout of the held revision to see each change
   in full:

   ```bash
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

2. To apply it, [apply it by hand](./workflows.md#apply-by-hand) from a clean checkout of the held
   revision. The next push's run decides and guards on its own commit, and its plan holds every
   change since the tag, so apply before it or after it, and never while a `release` job runs. Once
   the tag holds the applied revision, rerun the held run's failed jobs with
   `gh run rerun <run_id> --failed`. Its rerun finds the commit deployed, applies nothing and
   passes.

3. To drop the change, revert it in a PR. The revert's own run then finds nothing to hold.

Apply a held plan that replaces imp's `tag:imp` key from a 1Password session that writes the `cloud`
vault, because the job's account cannot write it.

A by-hand apply of a held plan that creates or replaces the token of Grafana's MCP account skips the
copy into the `agents` vault. A replace deletes the old token first, so the MCP server fails to
connect until you copy the new token, as [Rotate a credential](./workflows.md#rotate-a-credential)
describes.

## Rotate the job's credentials

When you rotate an item that `.env` references, update both the item in `cloud` and its copy in
`cloud-deploy`, or the job reads the old value. The service account's token has no expiry. To
replace the token, make a new account, replace the environment secret, then delete the old account.
