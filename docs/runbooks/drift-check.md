# The scheduled drift check

If you get a prod drift or failure alert, open the host journal. The host check compares live
resources with recorded state and skips Onidel and Kubernetes. Run the full check locally against
deployed code. Rerun the host check after you fix drift, install credentials, or rotate them. See
[Drift on either side of the apply](../architecture/deployment/pulumi-applies.md#drift-on-either-side-of-the-apply).

## Respond to a Discord alert

1. On `geoffcloud`, run the journal command from the alert. If you cannot read the host journal,
   query Loki with `{job="journal", unit="drift-check.service"}`. For a drift alert, read the
   refresh plan to find the changed resources. For a failed check, read the errors before the alert
   line to find which step failed.
2. If the check could not take the prod lease, look up who holds it.

   ```bash
   bun run ops:host -- 'kubectl -n kube-system get lease cloud-prod-state -o yaml'
   ```

   Read `spec.holderIdentity` and the lease times. An expired lease can still name its last holder.
   If the lease is active, wait for the holder to finish or for the lease to expire. See
   [The prod lease and the Pulumi update lock](../architecture/deployment/pulumi-applies.md#the-prod-lease-and-the-pulumi-update-lock).

3. For drift, follow [Answer drift](#answer-drift). For a failed check, use the journal to diagnose
   and fix the failure. Then [run the check by hand](#run-the-check-by-hand). If the Discord post
   failed, read the check result above the Discord error in the journal and restore delivery before
   relying on alerts again.

If a downloaded provider plugin cannot start on NixOS, check its interpreter. For a plugin that
needs the Nix store loader, package it under `nixos/packages/` and add it to the service's path. Use
the imp provider as an example. See
[Pins and locks](../architecture/deployment/release-pins.md#pins-and-locks) before changing its pin.

## Answer drift

1. Use a clean checkout of `deployed/prod` with dependencies installed and access to the `cloud`
   vault. Run the full check.

   ```bash
   bun run drift
   ```

   Use the refreshed preview to compare live resources with the deployed code. Read the host journal
   for differences between live and recorded state.

2. If the live change is wrong, revert it at its source or restore the declared value with a manual
   apply. If you accept the live change, merge a PR that makes the code match it. Check the
   `release` job after the merge. If the job holds the apply, follow
   [Answer a held run](./prod-apply.md#answer-a-held-run).
3. If you apply by hand, follow [Apply by hand](./workflows.md#apply-by-hand). At the baseline
   check, account for every difference before proceeding. Review the refreshed preview. Run the
   apply command from the revision you previewed. With `--refresh`, Pulumi records the live values
   in state before applying the reviewed code.

   ```bash
   bun run ops:up -- --yes --refresh
   ```

   Run `bun run drift` from the applied revision. Record both results. Move `deployed/prod` after
   a clean check.

4. [Run the check by hand](#run-the-check-by-hand). Expect a fresh `run-host-drift-check: no drift`
   line before you close the alert.

## Run the check by hand

1. Start the service. Wait for the command to return.

   ```bash
   bun run ops:host -- 'systemctl start drift-check.service'
   ```

2. Read the latest run in the journal.

   ```bash
   bun run ops:host -- 'journalctl -u drift-check.service -n 200 --no-pager'
   ```

   Look for `run-host-drift-check: no drift` from this run. If systemd skipped the service because
   the credentials file is missing, [install the credentials](#set-up-the-check). If you see drift
   or an error, follow [Respond to a Discord alert](#respond-to-a-discord-alert) with the journal
   you opened.

To check when the timer last ran and when it will run next, use
`bun run ops:host -- 'systemctl list-timers drift-check.timer --no-pager'`.

## Set up the check

1. In the 1Password vault `cloud`, create or verify each item with the exact title and fields below.

   | Item                   | Fields                                              | Value or scope                                                                                |
   | ---------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
   | `r2-pulumi-state-read` | `access-key-id`, `secret-access-key`, `backend-url` | R2 Object Read only, scoped to the state bucket. Copy the backend URL from `r2-pulumi-state`. |
   | `cloudflare-read`      | `credential`                                        | Cloudflare API token with the read permissions below.                                         |
   | `tailscale-read`       | `client-id`, `client-secret`, `tailnet`             | Tailscale OAuth client with the read scopes below.                                            |
   | `pulumi-passphrase`    | `credential`                                        | The passphrase for prod state, as used by `.env`.                                             |
   | `alert-webhook`        | `credential`                                        | The Discord webhook used by `.env`.                                                           |

   Grant the Cloudflare token the following read permissions. See the
   [Cloudflare API permission list](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).

   - For the account that owns the zones, grant Cloudflare Tunnel Read, Access: Apps and Policies
     Read, Access: Organizations, Identity Providers, and Groups Read, Workers Scripts Read, and
     Workers R2 Storage Read.
   - For `geoff.cloud` and `nixwashere.com` only, grant Zone Read, DNS Read, and Zone Settings Read.

   Grant the Tailscale OAuth client `policy_file:read` and `auth_keys:read`. Include
   `devices:posture_attributes:read` and `devices:core:read` because Tailscale requires them for
   policy access. Leave tags unset. See
   [Tailscale trust credentials](https://tailscale.com/docs/reference/trust-credentials#scopes).

2. Install the credentials from a checkout with access to the vault and root SSH on `geoffcloud`.
   Keep the installed file on the host and never print its contents. You can read secrets in
   Pulumi state with the R2 credential and passphrase together.

   ```bash
   bash scripts/install-drift-check-credentials.sh
   ```

   Expect the installer to report that it wrote the root-only file at
   `/var/lib/tank-cloud/host-secrets/drift-check/credentials`.

3. If the timer is missing, follow [Switch the host](./workflows.md#switch-the-host) from `main`.
   Confirm that the timer is listed before proceeding.
4. [Run the check by hand](#run-the-check-by-hand) and look for a clean result.

## Rotate the check's credentials

1. If you are rotating a read credential, create its replacement with the scopes in
   [Set up the check](#set-up-the-check). Update its 1Password item. Keep the old credential active
   until you verify the replacement.
2. Run `bash scripts/install-drift-check-credentials.sh` after updating an item, including
   `pulumi-passphrase` or `alert-webhook`. Expect the installer to replace the credentials file. The
   service loads the updated file on its next run.
3. [Run the check by hand](#run-the-check-by-hand) and confirm that the refresh runs with the new
   credentials. Then revoke the old credential at its source. If you changed the webhook, confirm
   Discord delivery on the next drift or failure alert because a clean run sends no alert.
