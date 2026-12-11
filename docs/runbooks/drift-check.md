# The scheduled drift check

A systemd timer on geoffcloud checks prod for drift every day, and posts to Discord when it finds
drift or the run fails. The check runs a preview-only refresh, which compares each resource's live
state with the state file and changes neither. It leaves out the Onidel and Kubernetes resources. It
reads a root-only credentials file on the host, filled from the 1Password vault `cloud`. No GitHub
workflow reads that vault. For what the check covers and why it runs on the host, see
[Drift on either side of the apply](../architecture/deployment/pulumi-applies.md#drift-on-either-side-of-the-apply). Use this
runbook to set the check up, run it by hand, read a run, answer drift and rotate the check's
credentials.

## What holds what

| Where                                                      | Holds                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| the 1Password vault `cloud`                                | the items in [Create the items](#create-the-items)                             |
| `/var/lib/tank-cloud/host-secrets/drift-check/credentials` | the check's nine values, mode 0400 root, on the encrypted host-secrets dataset |
| `drift-check.timer`                                        | the daily start time, which the host's NixOS module sets                       |
| `drift-check.service`                                      | one run: the wait for the prod lock, the refresh and the alert                 |
| `/var/lib/drift-check`                                     | the service's state directory, which holds the Pulumi plugins it downloads     |

**CAUTION:** The credentials file holds the passphrase, which decrypts every secret in the Pulumi
state, and the R2 token, which reads the state. Together they expose the Onidel API key and the k3s
kubeconfig that the state holds in its provider config, as well as each secret the program
generated. Never copy the file off the host, and never print it.

The service runs as a dynamic user, with no capabilities, and reads the file through systemd's
credentials. The check gets every value but the webhook in its environment, and the alert gets only
the webhook. systemd mounts a dynamic user's state directory with noexec, so the unit lists that
directory in `ExecPaths=` to let the plugins downloaded there start. Until the file exists, systemd
skips the service, so a run before the setup leaves nothing in Discord.

The check and the release job share the prod lock, the Lease `cloud-prod-state` in k3s's
`kube-system` namespace, so neither uses the state while the other does
([Drift on either side of the apply](../architecture/deployment/pulumi-applies.md#drift-on-either-side-of-the-apply) has the reasons). The
dynamic user cannot read k3s's admin kubeconfig, so systemd takes the lock as root before the check
and releases it as root after. While a Main run's release job holds the lock, a drift-check run
waits. When it cannot take the lock, it skips the check and posts the failed alert, never the drift
alert. To see who holds the lock:

```bash
ssh -o BatchMode=yes root@geoffcloud kubectl --namespace kube-system get lease cloud-prod-state --output yaml
```

`spec.holderIdentity` is `drift-check <invocation_id>` or `deploy-prod <run_id>` while one of them
holds the lock, and has no value when no one does.

## Create the items

Create these items in `cloud` with these exact item and field names: the install script reads them
by name.

| Item                   | Fields                                              | What it is, and its scope                                                                                                |
| ---------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `r2-pulumi-state-read` | `access-key-id`, `secret-access-key`, `backend-url` | an R2 API token with Object Read only, on the state bucket only; `backend-url` is a copy of the `r2-pulumi-state` item's |
| `pulumi-passphrase`    | `credential`                                        | the passphrase that encrypts the state's secrets, the item `.env` reads                                                  |
| `cloudflare-read`      | `credential`                                        | a Cloudflare API token with only the read permission groups below                                                        |
| `tailscale-read`       | `client-id`, `client-secret`, `tailnet`             | a Tailscale OAuth client with only the scopes `policy_file:read` and `auth_keys:read`, and no tags                       |
| `alert-webhook`        | `credential`                                        | the Discord webhook, the item `.env` reads                                                                               |

Give the Cloudflare token these permission groups, and no edit group:

- Account, for the account that holds the zone: Cloudflare Tunnel Read; Access: Apps and Policies
  Read; Access: Organizations, Identity Providers, and Groups Read; Workers Scripts Read; Workers R2
  Storage Read.
- Zone, for `geoff.cloud` and `nixwashere.com` only: Zone Read; DNS Read; Zone Settings Read.

The file holds no Onidel key. A refresh that does not run the program configures each provider from
the state, where the Onidel provider's config holds the full-account API key. To keep that key
unused, the check leaves out every Onidel resource and never calls Onidel's API.

## Set up the check

Do these once, in order.

1. In 1Password, create the items `r2-pulumi-state-read`, `cloudflare-read` and `tailscale-read` in
   `cloud`, as [Create the items](#create-the-items) describes. `pulumi-passphrase` and
   `alert-webhook` exist in `cloud`, because `.env` reads them.
2. From a machine where `op` reads `cloud`, install the credentials file on the host:

   ```bash
   bash scripts/install-drift-check-credentials.sh
   ```

   Expect `installed: /var/lib/tank-cloud/host-secrets/drift-check/credentials (9 lines, mode 400)`.
   The script sends the values on SSH's standard input, never on a command line.

3. Switch the host to a `main` that holds the drift check, as
   [Switch the host](./workflows.md#switch-the-host) describes.
4. Run the check once by hand, as [Run the check by hand](#run-the-check-by-hand) describes, and
   expect it to pass.

## Run the check by hand

1. Start a run, and wait for it to end:

   ```bash
   ssh -o BatchMode=yes root@geoffcloud systemctl start drift-check.service
   ```

   The command returns when the run ends. It exits 0 when the check found no drift, and otherwise
   prints `Job for drift-check.service failed because the control process exited with error code.`
   and exits 1. The first run downloads the Pulumi plugins that the state records, so it takes
   longer than later ones.

2. Read the run's log:

   ```bash
   ssh -o BatchMode=yes root@geoffcloud journalctl -u drift-check.service -n 200 --no-pager
   ```

   Expect its last line from the check to be `run-host-drift-check: no drift`. For every other
   ending, see [Read a run](#read-a-run).

## Read a run

A run's log is in the journal on the host, and in Loki as
`{job="journal", unit="drift-check.service"}`. Each Discord alert ends with the command that prints
its own run, such as
`on geoffcloud: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=<invocation_id>`. To see
when the timer last ran and runs next:

```bash
ssh -o BatchMode=yes root@geoffcloud systemctl list-timers drift-check.timer --no-pager
```

The refresh's plan in the log shows each resource that differs. A run ends in one of these ways:

- It passes, with `run-host-drift-check: no drift`: the live state matches the state file for every
  resource the check reads.
- It fails with status 7, the log ends with `run-host-drift-check: posted the drift alert`, and
  Discord shows `The scheduled drift check found drift in prod`: the refresh found a change.
  [Answer drift](#answer-drift).
- It fails with another status, the log ends with `run-host-drift-check: posted the failed alert`,
  and Discord shows `The scheduled drift check failed`: the refresh failed, a provider plugin could
  not start, the check ran out of time (status 124), the credentials file is incomplete, the run
  could not take the prod lock, or another step failed, with
  `run-host-drift-check: the run failed (exit <status>)` in the log. The lines before the alert give
  the cause. A run that could not take the prod lock logs
  `run-host-drift-check: a Main run's release job held the prod lock past the wait`, or
  `run-host-drift-check: taking the prod lock failed (exit <status>)` after kubectl's error.

  When the log shows `Could not start dynamically linked executable` after a plugin's path, that
  plugin is linked against glibc, and NixOS starts no such binary from a download. Package it in
  `nixos/packages/`, with its interpreter set to the store's loader, and add it to the unit's
  `path`, as `impz-pulumi-plugin.nix` does for imp's plugin. The engine then starts it from `PATH`.
  The release check's imp bump moves `@impz/pulumi` in `infra/package.json` and that file's version
  and digest together, and Renovate leaves the package alone. When you move one by hand, move the
  other in the same PR: `nix flake check` fails until the two match.

- It fails, and the log ends with `run-host-drift-check: the alert failed (exit <status>)`: Discord
  refused the post or the host could not reach it. Read the check's own result in the lines before.
- It never starts, and `systemctl status drift-check.service` shows that its `ConditionPathExists=`
  was not met: the credentials file is missing. Install it as [Set up the check](#set-up-the-check)
  describes.

## Answer drift

1. Find what changed. From a clean checkout of `main` on your own machine, run the full drift check
   with the `cloud` vault, which also reads the resources the scheduled check leaves out:

   ```bash
   bun run drift
   ```

2. Decide which side is right. When the live change is wrong, undo it at its source, or apply `main`
   by hand, as [Apply by hand](./workflows.md#apply-by-hand) describes. When the live change is
   right, change the code to match it in a PR.
3. When you changed the code, record the live change in the state. After the PR merges, the prod
   apply job's first drift check finds the same change and holds the run. Read the held plan and
   apply it, as [Answer a held run](./prod-apply.md#answer-a-held-run) describes. Its apply
   refreshes first, so it writes the live value into the state. Until then, every scheduled check
   reports the same drift.
4. Run the scheduled check by hand again on the host, as
   [Run the check by hand](#run-the-check-by-hand) describes, and expect it to pass.

When the prod apply job finds a drift first, it holds its run, as
[the prod apply job](./prod-apply.md#answer-a-held-run) describes.

## Rotate the check's credentials

The scoped tokens in `r2-pulumi-state-read`, `cloudflare-read` and `tailscale-read` exist only for
the check. To rotate one, mint a new token with the same scope, store it in its item, run
`bash scripts/install-drift-check-credentials.sh` again, then revoke the old token at its source.
After a change to `pulumi-passphrase` or `alert-webhook`, run the script again too. The service
reads the file at each start, so the next run takes the new values with no restart.
