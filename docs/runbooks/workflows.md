# Workflows

Preview infrastructure changes on your branch and check the production release after the merge. If
the release holds an apply, review the exact revision and check for drift before and after a manual
apply. Switch the host from a checked commit on `main` and copy impd's database before an imp
upgrade. When both credentials can coexist during a rotation, verify that each consumer uses the
replacement before revoking the old credential.

## Change infrastructure

1. Install the branch's dependencies, connect to the tailnet, and sign in to 1Password with access
   to `cloud`. From the repo root, build the SDK and preview against production.

   ```sh
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

2. Check that the preview matches your change. Review each replacement and deletion. Have the owner
   review any Tailscale policy diff because Pulumi writes the whole policy.
3. After the PR merges, [read the push run](#read-the-production-run) and link it on the PR. If you
   need a rebuilt image, verify the digest in the applied revision's `infra/Pulumi.prod.yaml` after
   the image pin PR merges. See
   [Published images](../architecture/deployment/release-pins.md#published-images).

### Change stack config

1. From `infra/`, set the key in the prod stack config.

   ```sh
   op run --env-file=../.env -- pulumi config set --stack prod <key> <value>
   ```

   For a secret, add `--secret` and omit the value to use the prompt. Expect the change in
   `infra/Pulumi.prod.yaml`. If `op run` fails on an inherited `op://` reference, unset the variable
   that holds the reference and retry.

2. Preview the change and land it through a PR as in
   [Change infrastructure](#change-infrastructure).

## Read the production run

1. Open the merge's `Main` push run with `gh run view <run_id> --log`. If a newer push replaced the
   waiting run, open the run for the commit that includes your change.

2. Read the `release` summary. Expect the job to move `deployed/prod` after the apply and both drift
   checks. If the job skipped the apply, check whether the tag covers the revision or the tagged
   revision has the same Pulumi inputs. If the guard held the plan, follow
   [Answer a held run](#answer-a-held-run). See
   [Production Pulumi applies](../architecture/deployment/pulumi-applies.md).
3. If `release` failed, read the first failed step. Check the
   [prod lease holder](#find-the-prod-lease-holder) if the job could not take the lease. If Pulumi
   reports a stale update lock, [check whether the writer has stopped](#clear-a-stale-pulumi-lock).
   If the apply started, inspect live resources for partial changes. If only the tag move failed,
   use the revision in `Check out the deployed revision` as the baseline and verify zero drift from
   the applied revision before you [advance the tag](#advance-deployedprod).
4. If nixie's sandbox image job blocked the apply, follow
   [nixie's failure procedure](./nixie.md#failures). If `deploy-check` failed after the tag moved,
   read the API and doctor output in `release`. Run
   [nixie's deploy checks](./nixie.md#check-a-deploy) and record the live results on the PR. A rerun
   of the deployed revision skips the apply and its nixie checks.
5. After fixing a transient failure, rerun the failed jobs with `gh run rerun <run_id> --failed`.
   Wait for the result in the original push run. If the fix needs a code change, open a PR and read
   the push run for its merge.

### Answer a held run

1. Read the reason and copy the revision from the `release` summary. If the remote `deployed/prod`
   tag covers the revision, go to step 3.
2. To withdraw the change, revert it in a PR and check its push run for holds. To ship it,
   [apply by hand](#apply-by-hand) from the held revision. If the host must switch first,
   [check the host](#check-the-host-before-a-switch) before the apply.
3. Once the tag covers the held revision, run `gh run rerun <run_id> --failed`. Expect the job to
   skip the apply.

### Apply by hand

1. Wait for unfinished `Main` push runs. Agree with the owner to pause merges and other manual
   updates until you update the tag. Check the [prod lease](#find-the-prod-lease-holder). Run the
   manual procedure outside the scheduled drift check because the manual apply takes no lease.
   Connect to the tailnet and use clean checkouts with dependencies installed and access to the
   `cloud` vault.
2. Read the remote baseline with `git ls-remote origin refs/tags/deployed/prod`. Fetch that revision
   and run `bun run drift` from a clean checkout of it. If the tag is missing, use the last applied
   revision. Record the revision and result. For an empty stack, start at step 3.

   Expect zero changes. If the check shows differences, account for each with the owner before
   proceeding. Record which live changes you will keep and which the apply will restore. You may see
   expected differences after a change to a vault item or to impd's identity keys. Resolve
   unexplained differences and any errors from the drift check before you apply. See
   [Answer drift](#answer-drift).

3. Use a clean checkout of the held revision, or current `main` for other manual applies. If you
   recorded a baseline, verify that the candidate includes it. Build the SDK and preview.

   ```sh
   bun run sdk:build
   bun run ops:preview -- --refresh --diff
   ```

   Check that the plan makes exactly the reviewed changes. Check image pins at this revision. Get
   the owner's review of any Tailscale policy diff and approval of the exact effect of any change
   that costs money, deletes data or cannot be undone.

4. If the plan replaces imp's tailnet key, use a 1Password session that can write to `cloud`. If the
   plan creates or replaces Grafana's MCP token, set `GRAFANA_MCP_OP_TOKEN` as in
   [Rotate Grafana's MCP token](#rotate-grafanas-mcp-token).
5. Apply from the checkout you previewed. Pulumi refreshes state and changes live resources. Pass
   any resource selection or replacement flags from the reviewed preview to the apply too.

   ```sh
   bun run ops:up -- --yes --refresh
   ```

   If the apply fails, inspect live state and preview again before retrying.

6. Run `bun run drift` from the applied revision. Resolve any drift before updating the tag.
   Record the applied revision and drift result on the PR or issue. Include the baseline result
   if you ran that check.
7. [Advance the tag](#advance-deployedprod). If it is missing, [set it](#set-deployedprod-once).

### Advance deployed/prod

1. Use the recorded baseline and the applied revision that passed the second drift check. The push
   advances the production tag only if it still points to the recorded baseline.

   ```sh
   git merge-base --is-ancestor <baseline_revision> <applied_revision> &&
     git push --force-with-lease=refs/tags/deployed/prod:<baseline_revision> \
       origin <applied_revision>:refs/tags/deployed/prod
   ```

2. Confirm that `git ls-remote origin refs/tags/deployed/prod` shows the applied revision.

### Clear a stale Pulumi lock

1. Identify the writer from the Pulumi error and the `Main` run logs. Ask the operators who last ran
   a refresh or apply and confirm that the writer has stopped. You can still find the last holder in
   an expired prod lease.
2. Wait for unfinished `Main` push runs and confirm with the owner that no manual update is active.
   Cancelling a live update can leave production partly applied. With the owner's approval, clear
   the abandoned update lock.

   ```sh
   bun run ops:cancel-prod-lock -- --yes
   ```

3. Run `bun run drift` from `deployed/prod`. Expect Pulumi to read the stack. Account for any
   partial changes before retrying. See
   [The prod lease and the Pulumi update lock](../architecture/deployment/pulumi-applies.md#the-prod-lease-and-the-pulumi-update-lock).

### Set up the production release

1. In 1Password, create the `cloud-deploy` vault. Copy the items that `.env` uses on `main` and at
   the production baseline. Keep the same names for the items and their fields. Create a service
   account with read access to only that vault.
2. In GitHub, create the `release` environment and restrict it to `main`. Set its
   `OP_SERVICE_ACCOUNT_TOKEN` secret to that account's token so the job can read the vault.
3. If production lacks the `tag:cloud-deploy` policy, have the owner review the diff and
   [apply it by hand](#apply-by-hand). In Tailscale, create a GitHub OpenID Connect credential for
   `repo:zgeoff/cloud:environment:release` with Auth Keys write access and only `tag:cloud-deploy`.
   Set `TS_DEPLOY_CLIENT_ID` and `TS_DEPLOY_AUDIENCE` in the `release` environment so the job can
   join the tailnet. See
   [Tailscale trust credentials](https://tailscale.com/docs/reference/trust-credentials).
4. Install the deploy tag GitHub App, `zgeoff-cloud-deploy-tag`, with Contents and Workflows write
   access on this repo. Set the environment secrets `DEPLOY_TAG_APP_CLIENT_ID` and
   `DEPLOY_TAG_APP_PRIVATE_KEY` so the job can advance the tag.
5. If needed, [set the tag](#set-deployedprod-once). On the next push that changes Pulumi inputs,
   [read the run](#read-the-production-run) to verify the setup.

### Set deployed/prod once

1. Find the last manually applied revision in the PR or issue. Run `bun run drift` from a clean
   checkout of that revision. Expect zero changes. If the check finds differences,
   [investigate the drift](#answer-drift) before tagging.
2. Push a lightweight tag to set the baseline for the next release.

   ```sh
   git tag deployed/prod <applied_revision> &&
     git push origin refs/tags/deployed/prod
   ```

   Confirm that `git ls-remote origin refs/tags/deployed/prod` shows the checked revision.

## Respond to a drift alert

1. On `geoffcloud`, run the journal command from the Discord alert. If you cannot read the host
   journal, query Loki with `{job="journal", unit="drift-check.service"}`. Read the refresh plan for
   drift. If the check failed, look for the error in the lines before the alert.
2. If the check could not take the lease, [check its holder](#find-the-prod-lease-holder). After the
   holder finishes, run the check again. If you find a Discord posting error in the journal, read the
   check result above the error and restore alert delivery.
3. If the run found drift, follow [Answer drift](#answer-drift). If the check failed, fix the cause
   and [run it again](#run-the-drift-check-on-the-host). If a downloaded plugin needs the Nix store
   loader, package it in `nixos/packages/` and add it to the service's path. Use the imp provider as
   an example. See [Pins and locks](../architecture/deployment/release-pins.md#pins-and-locks).

### Find the prod lease holder

Read `spec.holderIdentity` and the lease times. You can still find the last holder after the
lease expires.

```sh
bun run ops:host -- 'kubectl -n kube-system get lease cloud-prod-state -o yaml'
```

If the lease is active, wait for its holder to finish or for it to expire.

### Answer drift

1. Run `bun run drift` from a clean checkout of `deployed/prod` with access to the `cloud` vault.
   Compare live resources with the deployed code. Use the host journal to see differences from
   recorded state. See
   [Drift on either side of the apply](../architecture/deployment/pulumi-applies.md#drift-on-either-side-of-the-apply).
2. If the live change is wrong, revert it at the source or [apply by hand](#apply-by-hand) to
   restore the declared value. If the live change is right, merge a PR that declares it and
   [answer the held run](#answer-a-held-run) if the guard holds it. When you apply by hand with a
   refresh, Pulumi records the accepted live state before applying the reviewed code.
3. Run the full check again if you reverted at the source. After either recovery,
   [run the host check](#run-the-drift-check-on-the-host) and confirm a clean result before closing
   the alert.

### Run the drift check on the host

1. Run `bun run ops:host -- 'systemctl start drift-check.service'` and wait for it to return.
2. Run `bun run ops:host -- 'journalctl -u drift-check.service -n 200 --no-pager'`. Confirm a fresh
   `run-host-drift-check: no drift` line. If systemd skipped the run because the credentials are
   missing, [install them](#set-up-the-host-drift-check).

### Set up the host drift check

1. Create or verify these items in the 1Password vault `cloud`. Use the exact item and field names.

   | Item                   | Fields                                              | Value or scope                                                                   |
   | ---------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------- |
   | `r2-pulumi-state-read` | `access-key-id`, `secret-access-key`, `backend-url` | R2 Object Read on the state bucket. Copy the backend URL from `r2-pulumi-state`. |
   | `cloudflare-read`      | `credential`                                        | Cloudflare token with the read permissions below.                                |
   | `tailscale-read`       | `client-id`, `client-secret`, `tailnet`             | Tailscale OAuth client with the read scopes below.                               |
   | `pulumi-passphrase`    | `credential`                                        | The prod stack passphrase used by `.env`.                                        |
   | `alert-webhook`        | `credential`                                        | The Discord webhook used by `.env`.                                              |

   For the Cloudflare account, grant Cloudflare Tunnel Read, Access: Apps and Policies Read, Access:
   Organizations, Identity Providers, and Groups Read, Workers Scripts Read, and Workers R2 Storage
   Read. For `geoff.cloud` and `nixwashere.com` only, grant Zone Read, DNS Read, and Zone Settings
   Read. See the
   [Cloudflare permission list](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).

   For Tailscale, grant `policy_file:read`, `auth_keys:read`, and the required
   `devices:posture_attributes:read` and `devices:core:read`. Leave tags unset. See
   [Tailscale scopes](https://tailscale.com/docs/reference/trust-credentials#scopes).

2. From a checkout with vault access and root SSH to `geoffcloud`, run
   `bash scripts/install-drift-check-credentials.sh`. Expect the installer to report the root-only
   credentials file. Keep the file on the host because you can use those credentials to decrypt
   secrets in state.
3. If the timer is missing, [switch the host](#switch-the-host). Confirm that
   `systemctl list-timers drift-check.timer` on the host lists the next run.
4. [Run the check](#run-the-drift-check-on-the-host) and confirm a clean result.

## Switch the host

1. Use a checkout of `main` that matches `origin/main` and has no tracked edits. Wait for
   [a Main run that covers the commit](#check-the-host-before-a-switch).
2. Before an atc major bump, roll out the matching gateway image and wait for the old pods to exit.
   Before an impd major bump, deploy a nixie release that accepts it. If impd adds a secret kind,
   pin an atc daemon that accepts it. See
   [Release compatibility](../architecture/deployment/host-switches.md#release-compatibility).
3. For an imp change, [copy impd's database](#upgrade-imp) before activation. Before a risky host
   change, get the owner's approval for an Onidel system disk snapshot. Run
   `op run --env-file=.env -- bun run onidel:snapshot pre-<change>` and wait for the snapshot to
   become available.
4. Run `bun run ops:switch-host`. Expect the script to build and activate the same system path. If
   it reports a k3s stop or restart, rerun with `--allow-k3s-restart` only in the owner's approved
   window. If you need to stop guests for a huge page pool change, review the stop order with
   `bash scripts/stop-ordinary-page-imps.sh --plan root@geoffcloud`. When you stop the guests, you
   lose their running state and keep their disks. Use `--stop-ordinary-page-imps` only in the
   approved pool window.
5. Check the output for failed systemd units and nixie advisories. Expect the live checks to pass
   and the script to report that `deployed/host` moved. If a check fails after activation, inspect
   the running host before relying on the tag. If the host reserves fewer huge pages than configured,
   arrange a reboot to reserve them at boot. Then rerun the switch. If only the tag push failed,
   verify the running commit and use the command printed by the script. See
   [Host switches](../architecture/deployment/host-switches.md).

### Check the host before a switch

1. If you need an early check before merging, run
   `bun run ops:main-run -- --tests nixos-checks <branch>` for a pushed branch. For a live switch,
   wait for a successful push or scheduled `Main` run on the target commit or an ancestor with the
   same check inputs. Never use a manually dispatched run to qualify a commit for a switch.
2. Find the merge's push run with `gh run list --workflow main.yml --branch main --event push`. Wait
   with `gh run watch <run_id> --exit-status`. If a newer push replaced the waiting run, wait for a
   run that covers the newer commit. Switch from that checked commit on `main`.
3. If the run failed, fix a check broken by the commit in a PR. For a transient failure, rerun the
   failed jobs on the original push run. If only the production apply was held, wait for a
   successful scheduled run that covers the commit before switching.
4. Confirm coverage with `bash scripts/find-nixos-check-run.sh HEAD`. When it prints a run URL,
   return to [Switch the host](#switch-the-host).

## Upgrade imp

1. Read the release notes for migrations and host settings. Review the bump PR, or
   [pin the release by hand](./release-check.md#pin-a-release-by-hand). Move the NixOS module,
   imp-host, imp-base and Pulumi provider together. See
   [Pins and locks](../architecture/deployment/release-pins.md#pins-and-locks).
2. Run `bash scripts/copy-impd-db.sh imp-<old_version>-pre-<new_version>` while impd runs. Expect
   `ok` for the integrity check and `COPY-INFO` with the copy under `/root/imp-db-backups/`. Use
   this copy for [a database restore](./restore-geoff-cloud.md#2-roll-impds-database-back).
3. After the bump merges, [check the host](#check-the-host-before-a-switch). Then
   [switch the host](#switch-the-host) to activate the pinned imp-host image and restart impd.
4. Verify the impd version with `bun run ops:host -- 'podman exec imp-host impz info'`. From the
   tailnet, expect HTTP 200 from `https://dash.impz.geoff.cloud/health`. Check the imp dashboard in
   Grafana for impd's logs.
5. [Check the host's agent image build](./agent-image.md#the-hosts-build). Expect a passing build
   from the commit that pins the new imp-base.

## Rotate a credential

1. If you issue the replacement yourself, create it at its source. For credentials read through
   `.env`, update the item in `cloud` and its copy in `cloud-deploy`. Keep the stack passphrase
   until you migrate the encrypted state and stack config.
2. Deliver the replacement to its consumer.

   | Credential                                                                    | Delivery and check                                                                                                                                                                                 |
   | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Onidel, Cloudflare and Tailscale provider credentials or R2 state credentials | Run a preview with the new credentials. The next deploy job reads the copy in its vault.                                                                                                           |
   | Discord webhook or mention ID                                                 | [Apply by hand](#apply-by-hand). Review the Worker's webhook change when the URL changes and Alertmanager's Secret when Discord alerts are enabled.                                                |
   | k3s kubeconfig or GHCR pull token                                             | For k3s, run `bash scripts/connect-k3s.sh`, then preview with the new kubeconfig. For GHCR, follow [Rotate the pull token](./ghcr-pull-token.md#rotate-the-token).                                 |
   | imp's Cloudflare DNS token or tunnel token                                    | For DNS, run `bash scripts/install-imp-dns-token.sh`. impd picks up the token without a restart. For the tunnel, follow [Install impd's tunnel token](#install-impds-tunnel-token).                |
   | imp's reusable tailnet key (`tag:imp`)                                        | [Apply by hand](#apply-by-hand) with write access to `cloud`. Verify that Pulumi writes `imp-tailscale-authkey`.                                                                               |
   | Pulumi-managed impd secret or rotated impd identity keys                      | [Apply by hand](#apply-by-hand). Expect the secret update or the issuer ConfigMaps and affected boxxy and pepys ingest workloads in the plan. Account for those differences in the baseline check. |
   | Grafana's MCP token                                                           | [Replace the token or repeat the vault copy](#rotate-grafanas-mcp-token).                                                                                                                          |

3. If you changed the webhook, the stack passphrase through its migration, or a read credential for
   the host drift check, run `bash scripts/install-drift-check-credentials.sh`.
   [Run the host check](#run-the-drift-check-on-the-host) with the new credentials. Use the next
   drift or failure alert to verify a changed webhook.
4. If both credentials can stay active, verify the replacement before revoking the old one.
   To rotate the deploy service account itself, replace `OP_SERVICE_ACCOUNT_TOKEN` in the `release`
   environment with the token of a new read-only account. Verify that a release needing an apply
   can read the vault, then revoke the old account.

To rotate an atc daemon token, use the mounted host files in
[the host credential recovery procedure](./lost-disk.md#lose-vdb). For the gateway token, update
both vault copies and review the Kubernetes Secret change. Coordinate the manual apply and the
`atc-daemon` restart in one approved window because the gateway and daemon must use the same token.
For the daemon's imp token, restart after installing the host file. Run
`bun run ops:host -- 'systemctl restart atc-daemon && systemctl is-active atc-daemon'`. Confirm
`active` and run [the gateway smoke test](./atc-gateway-smoke.md).

### Rotate Grafana's MCP token

1. Set `GRAFANA_MCP_OP_TOKEN` in your environment from a 1Password service account with write access
   to the `agents` vault. Use it for both the preview and the apply.
2. To rotate the token, follow [Apply by hand](#apply-by-hand) and pass this flag to both commands.
   Pulumi deletes the old token before creating its replacement. MCP connections can fail until the
   new token reaches the vault.

   ```sh
   --replace 'urn:pulumi:prod::geoff-cloud::grafana:oss/serviceAccountToken:ServiceAccountToken::mcp-viewer'
   ```

3. If Pulumi rotated the token and skipped the vault copy, pass this flag in the manual procedure
   to repeat only the vault copy.

   ```sh
   --replace 'urn:pulumi:prod::geoff-cloud::command:local:Command::grafana-mcp-token-to-1password'
   ```

4. Expect the apply to finish without the skipped-copy message. Reconnect the MCP server and verify
   that it can query Grafana with the token from `grafana-mcp`.

### Install impd's tunnel token

1. Install the token after the first apply or a tunnel replacement, or when the mounted file is
   missing after a host reinstall. If you rotated the token in Cloudflare, run the
   [manual apply](#apply-by-hand) first. Pulumi reads the token from Cloudflare and saves it as a
   stack output during the apply.
2. Replace the mounted token file and restart the connector by piping the stack output to the
   host from the repo root. Keep the token on standard input because Tailscale SSH logs commands.

   ```bash
   set -o pipefail
   (token=$(cd infra && op run --env-file=../.env -- pulumi stack output --stack prod --show-secrets impdMCPTunnelToken) && printf %s "$token") \
     | bun run ops:host -- 'mountpoint -q /var/lib/imp-host/secrets && t=$(tr -d "\n") && [ -n "$t" ] && printf %s "$t" | install -m 400 /dev/stdin /var/lib/imp-host/secrets/impd-mcp-tunnel-token && systemctl restart cloudflared-impz && systemctl is-active cloudflared-impz'
   ```

3. Expect `active`. Verify that an MCP client with access can connect to
   `https://impz.geoff.cloud/mcp`.

## Recover the host

For the system disk, follow [Reinstall the geoffcloud root disk](./reinstall-geoffcloud.md). For the
host, cluster, imps or impd's database, follow [Restore geoff.cloud](./restore-geoff-cloud.md). For
the gateway, follow [Back up and restore the atc gateway](./atc-gateway-backup-restore.md).
