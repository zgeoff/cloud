# Workflows

Use this runbook to make a live change to geoff.cloud: its infrastructure, its stack config, the
host or a credential. Each change lands through a squash PR to `main`. Run a live change from a
clean checkout of `main`, with two exceptions. The drift baseline check starts from the revision at
the tag `deployed/prod`. The answer to a held run previews and applies the held revision.

**CAUTION:** Preview every Pulumi change before you apply it. The token installs and the atc daemon
restart have no preview, so state their exact effect to the owner first. A change that costs money,
deletes data or cannot be undone needs the owner's approval of its exact effect.

## Change infrastructure

1. Edit `infra/`, and open a PR.
2. Preview it. The preview changes nothing:

   ```sh
   bun run sdk:build
   bun run ops:preview
   ```

   Read every replace and delete. If the preview changes the tailnet policy, ask the owner to review
   the diff first, because Pulumi replaces the whole policy file.

3. Merge it. Once CI passes on `main`, the `release` job of the `Main` workflow checks drift from
   the deployed revision, previews, applies and checks drift again, unless its guard holds the plan.
   To read its run or answer a held one, see [the prod apply job](./prod-apply.md).
4. Link the run on the PR or issue. Its log holds both drift results.

Pass Pulumi flags after `--`, such as `bun run ops:preview -- --diff`.

### Apply by hand

Apply by hand only for what the job cannot do: a first apply before the job is set up, a plan that
the job's guard held ([Answer a held run](./prod-apply.md#answer-a-held-run)), or a credential that
[Rotate a credential](#rotate-a-credential) delivers by hand.

**CAUTION:** Check that no `Main` run is in progress first
(`gh run list --workflow main.yml --event push --status in_progress`). Two applies at once race on
the stack.

1. Check the baseline from a clean checkout of the revision at the tag `deployed/prod`, or of the
   last revision applied by hand before the tag exists:

   ```sh
   bun run drift
   ```

   It exits non-zero on any change. Only the deployed code should give 0 changes. Record the
   revision and the result. Resolve drift before you go on.

2. From a clean current `main`, or from the held revision when you answer a held run, preview
   against the live state:

   ```sh
   bun run ops:preview -- --refresh
   ```

   Expect exactly the intended changes, reviewed on their PRs, and nothing else.

3. Apply:

   ```sh
   bun run ops:up -- --yes
   ```

4. Run `bun run drift` again, and expect 0 changes. Record both drift results on the PR or issue.
5. Once `deployed/prod` exists, move it to the revision you applied, so the job's next run starts
   from it:

   ```sh
   git tag -f deployed/prod <revision>
   git push --force origin refs/tags/deployed/prod
   ```

### Change stack config

Stack config lives in `infra/Pulumi.prod.yaml`, under the namespace `geoff-cloud`. Set a key from
`infra/`, through `op run` so Pulumi can decrypt the stack. `op run` also resolves each `op://`
reference in your shell's environment that the env file doesn't set. Before you run it, unset any
such variable that the cloud token cannot read, such as another repo's `*_TOKEN_REF`, or `op run`
fails on that vault:

```sh
cd infra
op run --env-file=../.env -- pulumi config set --stack prod <key> <value>
```

Land the YAML change through a PR, which the apply job applies after the merge.
`infra/Pulumi.prod.yaml` holds the keys; read the program's input loaders for what each one means.

## Switch the host

The host is the flake in `nixos/`. Build first, then switch, from a clean checkout of `main`. Both
run in a `nixos/nix` container on the host network, so you need no local Nix. Tailscale SSH
authenticates `root@geoffcloud`. The Docker volume `geoffcloud-nix-store` keeps the Nix store
between runs.

Run `bun run ops:switch-host`, which builds, then switches only after the build exits 0:

```sh
bun run ops:switch-host                               # build, switch, check the host runs the build
bun run ops:switch-host -- --build-only               # build and print the system path
bun run ops:switch-host -- --allow-k3s-restart        # switch in a planned k3s window
bun run ops:switch-host -- --stop-ordinary-page-imps  # switch in the hugetlb pool's window
```

1. It refuses a branch other than `main`, uncommitted changes, a `main` behind `origin/main`, or any
   git command that fails.
2. It refuses a commit that no green push or scheduled `Main` run on `main` covers, as
   [Check the host before a switch](#check-the-host-before-a-switch) describes. `--build-only` skips
   this gate, because it reaches no host.
3. It refuses a commit whose atc daemon pin is another atc major release than a running atc gateway
   pod's image, because atc breaks the daemon protocol only in a major release and the daemon
   handshake does not catch the break. It also stops when it finds no gateway pod, and checks again
   before the activation. For an atc major bump, first review and merge the pull request that pins
   the atc-gateway images' digests. The `pin-atc-gateway-images` job of the `Main` workflow opens it
   once the `images` job publishes the images. Let the `release` job of the `Main` workflow roll it
   out, then switch. `--build-only` skips this gate too.
4. It refuses a commit whose impd, the imp-host image's release, is a major release that a running
   nixie pod refuses, because nixie then retries its start without end while every host check
   passes. It also stops when it finds no nixie pod. A nixie pod accepts the major of its imp
   client, whose version the script reads from the `bun.lock` of the pod's nixie release on GitHub:
   `@impz/client` from nixie 0.35.1, and `@zgeoff/imp-client` before it. It accepts impd 2 beside a
   1.x client from nixie 0.28.0 on. From nixie 0.42.0 it also accepts each major in the
   `EXTRA_IMPD_MAJORS` set of its imp adapter, which the script reads from the release's source on
   GitHub. The script checks again before the activation. For an impd major bump, deploy a nixie
   release that accepts the new major first. `--build-only` skips this gate too.
5. It refuses a commit whose impd stores a secret kind that the commit's atc daemon pin does not
   accept, and names each such kind, because atc's auth binding then refuses every brokered secret
   of that kind and every cloud spawn and adopt fails with `auth_secret_mismatch`. It reads impd's
   kinds from the `SecretKindSchema` enum in `zgeoff/impz` at the imp-host release's tag, and atc's
   from the `BrokerSecretKind` union in `zgeoff/atc` at the pin's tag. For an impd that adds a kind,
   pin an atc release that accepts it first. `--build-only` skips this gate too.
6. It builds a `git archive` snapshot of that commit with `nix build --no-link`, so untracked files
   and edits made during the run never reach the build. A failed build stops the script, and nothing
   reaches the host.
7. It copies the built store path to the host with `nix copy`, then runs the copied system's
   `switch-to-configuration dry-activate`, which changes nothing and lists the units the activation
   would stop and restart. It stops with exit 1 and prints those lines when either list includes
   `k3s.service`, because nixie can stay down for minutes after k3s restarts. In a planned k3s
   window, run the switch again with `--allow-k3s-restart`: it prints the same lines and goes on.
8. With `--stop-ordinary-page-imps`, it stops each running or sleeping imp whose guest is on 4 KiB
   pages with `impz stop`, so the imp boots cold on the pool at its next use. impd gives guests on
   ordinary pages only the budget less the pool. When a pool change leaves them short, impd sleeps
   them at a time it picks and boots each fixed-memory imp cold on its next wake. The flag makes
   that move in a set order. The flag also stops every elastic imp, the dev imps included, which
   cannot run on the pool. Each imp keeps its disk and loses its processes and sessions. The stop
   order is the names in `IMP_STOP_ORDER`, then the other imps' names sorted, then the names in
   `IMP_STOP_LAST`. `bash scripts/stop-ordinary-page-imps.sh --plan <host>` prints the order and
   stops nothing, and `--check` fails naming each imp still on 4 KiB pages. It stops them after the
   last gate and before the activation reserves the pool, so a pool that comes up short leaves no
   guest on ordinary pages beside it. `impz stop` does not take an image builder, so a builder that
   runs on 4 KiB pages fails the switch before any stop: wait for its build to end, then switch
   again. Pass the flag only in a pool window the owner approved.
9. It sets the system profile to the built store path and runs its `switch-to-configuration switch`
   under `systemd-run`, as `nixos-rebuild` does. The flake is not evaluated again. Before the
   activation it appends the commit and the store path to `/var/lib/host-build-lag/switches` on the
   host, because the store path does not name the commit it was built from.
10. It fails unless the host's `/run/current-system` is the built path, then prints
    `systemctl --failed`, which should list nothing.
11. It runs `nixie health` in nixie's pod for its readiness report, up to 30 times 10 s apart, and
    fails with each readiness or dependency part that is not ready and nixie's reason for it, since
    a host that switches cleanly can still leave nixie unable to start. It prints each advisory part
    that is not ready, such as `conversation_turns`, and passes, because nixie answers while its
    turns fail.
12. It fails with each artifact that impd's `impz info` reports as bad, a missing or unreadable file
    of an image, template, checkpoint, sleep state or boot template, because every imp boot or
    restore from it then fails. It also fails on an impd older than 8.21.0, which reports none. A
    database restored across a change of the preview image can leave a bad image, as
    [the restore runbook](./restore-geoff-cloud.md#2-roll-impds-database-back) describes.
13. It fails with both counts when the host reserved fewer hugetlb pages than its system configures
    in `vm.nr_hugepages`, because impd refuses each boot and wake that the free pool cannot hold.
    The activation reserves a changed pool on the running host, where fragmented memory can leave it
    short. Reboot the host, which reserves the whole pool early in boot, then run the switch again.
14. It pushes the tag `deployed/host` on `origin` to the switched commit and prints
    `== deployed/host moved to <commit>`. The tag marks the commit the host runs, as `deployed/prod`
    marks the commit the `release` job of the `Main` workflow applied, so a change that reaches prod
    only through a switch counts as shipped once the host runs it. A switch that fails any earlier
    step leaves the tag where it was. The push forces the tag, because the last activation decides
    what the host runs, even when it activates an older commit. When `origin` refuses the push, the
    script exits with git's code and prints the
    `git push --force origin <commit>:refs/tags/deployed/host` that moves the tag by hand.

A timer on the host checks every hour whether it runs an older system or imp than the latest green
NixOS checks run on `main`, and after a day of that the `HostBehindLatestBuild` alert fires, as
[the troubleshooting runbook](./troubleshooting.md#hostbehindlatestbuild-or-hostbuildlagstale-fires)
describes. A switch clears it.

`bun run test:scripts` runs `scripts/switch-geoffcloud.bats`, which checks the gates with stub `gh`,
`docker` and `ssh`. After a switch, `ssh root@geoffcloud k3s kubectl get nodes` should show the node
`Ready`.

Before a risky host change, take an Onidel snapshot of the root disk:

```sh
op run --env-file=.env -- bun run onidel:snapshot pre-<change>
```

The flake also has checks: one for each of its modules and one for the impd database tools,
`test-utils` for the helpers and the stand-in impd they share, and `impd-restore` and
`impd-restore-boundaries`, NixOS VM rehearsals of `restore-impd-db` on one shared machine that need
KVM: `impd-restore-boundaries` holds the errors only a stand-in `systemctl` or `cmp` reaches.
`bun run test:nixos` builds every check the flake declares in a `nixos/nix` container, from a
snapshot of the working tree's tracked and unignored files. Its Nix store is the Docker volume
`cloud-nixos-checks-store`, never the switch's `geoffcloud-nix-store`.
`bun run test:nixos atc-daemon` builds one check.

### Check the host before a switch

The NixOS checks gate the switch; the merge does not wait for them. They run in the `nixos-checks`
job of the `Main` workflow, on each push to `main` that changes an input of the checks (the
`nixos-checks` entry of [`ci.yml`](../../.github/ci.yml) lists them) and every night. A dispatch
runs them too, but a dispatch covers nothing, whichever branch it names, because the switch reads
only a push or scheduled run. A pull request runs none of them, a release bump included, so a break
shows after the merge. A Renovate pull request starts no run; the nightly run checks its bump.

A green push or scheduled `Main` run on `main` covers its own commit and every later commit that
changes no input of the checks. A newer push waits behind the run in progress and replaces a run
that is already waiting, so a replaced commit gets its checks from the next push run that contains
it. A build substitutes the store paths it needs from `main`'s Actions cache of the paths that
cache.nixos.org does not serve, and a build on a push replaces that cache.

To switch before a run covers the commit:

1. Find the push run of the commit's merge, and wait for it:

   ```sh
   gh run list --workflow main.yml --branch main --event push --limit 5
   gh run watch <run_id> --exit-status
   ```

   Expect exit 0. When the run failed only at the `release` job's step `Fail the held run`, the
   guard held the prod apply, and the commit broke nothing. Switch once a nightly run that covers
   the commit passes, and answer the held run as
   [Answer a held run](./prod-apply.md#answer-a-held-run) says. When a job failed for a reason
   outside the commit, rerun it with `gh run rerun <run_id> --failed`; a rerun keeps the run's push
   event, so it covers the commit when it passes. Any other failed run means the commit breaks a
   check: fix it in a PR before you switch.

2. When no push run of the commit exists, because a newer push replaced it, wait for the next push
   run, or for the nightly run, which tests every check.
3. Run `bun run ops:switch-host`. Expect the switch script's first line to be
   `== checked by <run url>`.

`bun run ops:main-run -- --tests nixos-checks <branch>` dispatches the checks on a pushed branch, to
see them pass before a merge. Its run never lets a switch through.

`bash scripts/find-nixos-check-run.sh <commit>` prints the run that covers a commit, or nothing.

## Upgrade imp

imp is pinned in four places. Move all four together, in a bump pull request or
[by hand](./release-check.md#pin-a-release-by-hand):

| Pin                  | File                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| imp's NixOS module   | the `imp` input in `nixos/flake.nix`, and `nixos/flake.lock`                                                                                                      |
| the `imp-host` image | `services.imp.image` in `nixos/hosts/geoffcloud/configuration.nix`, by tag and digest                                                                             |
| the `imp-base` image | the `FROM` in `images/agent/Dockerfile`, and `services.preview.impRegistryImage` in the host config, by tag and digest                                            |
| the Pulumi provider  | `@impz/pulumi` in `infra/package.json` and `bun.lock`, and `version` and `sha256` in `nixos/packages/impz-pulumi-plugin.nix`, by release and the tarball's digest |

The [release check](./release-check.md) opens the bump pull request for each new imp release on the
`release-check/imp` branch, with all four pins moved. The `release bump merge` workflow merges it
once its checks pass, unless its labels hold it for a person, as
[When a bump merges on its own](./release-check.md#when-a-bump-merges-on-its-own) describes. The
merge changes nothing on the host. Do the steps that act on the host yourself; the pull request's
body lists them too. You can do the first before the merge:

1. Read imp's release notes for migrations and new host settings: before you merge a bump labelled
   `needs-review`, or after the merge for one that merged on its own.
2. Copy impd's database. Never tar the live files:

   ```sh
   bash scripts/copy-impd-db.sh imp-<old version>-pre-<new version>
   ```

   The copy and its `COPY-INFO` land in `/root/imp-db-backups/`. To put a copy back, follow
   [the restore runbook](./restore-geoff-cloud.md#2-roll-impds-database-back).

3. [Switch the host](#switch-the-host). The switch restarts impd.
4. Check: `ssh root@geoffcloud podman exec imp-host impz info` shows the new version,
   `https://dash.impz.geoff.cloud/health` answers 200 from the tailnet, and the `imp` dashboard in
   Grafana shows impd's logs.
5. Rebuild the agent image on the new imp-base, as [the agent image runbook](./agent-image.md)
   describes.

A merged bump that waits a day for the switch fires the `HostBehindLatestBuild` alert.

### Move impd's API host

Move the API host from `imps.geoff.cloud` to `dash.impz.geoff.cloud` and change nixie's config
together, because each side breaks the other until both land. Do it in one approved window, in this
order:

1. Run `impz ls` and check that no imp is named `dash`, because impd 7.12.0 refuses to start while
   one is. Copy impd's database as in step 2 above, and review the held Pulumi plan.
2. [Switch the host](#switch-the-host). Expect the switch's nixie check to fail after the
   activation, because nixie still calls the old name. The switch then skips its artifact and huge
   page checks and the move of `deployed/host`.
3. When `https://dash.impz.geoff.cloud/health` answers 200 from the tailnet, apply the held plan
   [by hand](./workflows.md#apply-by-hand). The guard holds the run because the new URL replaces the
   fixed-name `nixie-backup-config`. The apply rolls nixie to the new URL and runs the sandbox
   images job against it.
4. Check that nixie's `/health/ready` reports every part ready. Then run the two checks the switch
   skipped, `bash scripts/check-impd-artifacts.sh geoffcloud` and
   `bash scripts/check-hugetlb-pool.sh geoffcloud`, and move the tag with
   `git push --force origin <switched commit>:refs/tags/deployed/host`. Skip the artifact check on
   an impd older than 8.21.0, which reports no artifacts.

If you apply first, the sandbox images job calls a name that is not serving yet and blocks nixie's
rollout. To undo before the apply, restore the old host and its database copy
([the restore runbook](./restore-geoff-cloud.md)). After the apply, also revert this change on
`main` and apply again, so nixie returns to the old URL.

For the move from imp 5.0.0 on Docker to imp 6.0.0 on Podman, which takes more steps, follow
[the Podman switch runbook](./imp-podman-switch.md).

impd's database lives in `tank/imp`, which has a legacy mountpoint inside imp-host. The host's
`/var/lib/imp` is empty.

## Observe

For Grafana, the Loki and Prometheus queries, the external health check, and turning Discord alerts
on or off, see [the observe runbook](./observe.md).

## Rotate a credential

Store the new value in its 1Password item first, then deliver it. An item `.env` references has a
copy in the vault `cloud-deploy` for the apply job: update both. The passphrase and the alert
webhook have a third copy in the host's credentials file for the
[scheduled drift check](./drift-check.md#rotate-the-checks-credentials): install that file again
after a change to either.

| Credential                                                     | Deliver it with                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a provider credential: Onidel, Cloudflare, Tailscale, R2 state | nothing: the next run reads the new value through `op run`. Revoke the old one at its source                                                                                                                                                                       |
| `ALERT_WEBHOOK_URL`                                            | `bun run ops:up`, which updates the Worker's secret, and Alertmanager's Secret when `discordAlerts` is on                                                                                                                                                          |
| `ALERT_MENTION_USER_ID`                                        | `bun run ops:up`, which updates Alertmanager's Secret and restarts it when `discordAlerts` is on                                                                                                                                                                   |
| `PULUMI_CONFIG_PASSPHRASE`                                     | do not replace the item: the stack's secrets are encrypted with it. Changing it needs a migration                                                                                                                                                                  |
| imp's Cloudflare DNS token                                     | `bash scripts/install-imp-dns-token.sh`; impd rereads the file, no restart                                                                                                                                                                                         |
| impd's tunnel token (`impdMCPTunnelToken`)                     | [Install impd's tunnel token](#install-impds-tunnel-token); the connector restarts with it                                                                                                                                                                         |
| the k3s kubeconfig                                             | `bash scripts/connect-k3s.sh`, then a preview. Read it before any apply                                                                                                                                                                                            |
| `GHCR_PULL_TOKEN`                                              | the apply bracket in [the GHCR pull token](./ghcr-pull-token.md#rotate-the-token), then a pull check                                                                                                                                                               |
| imp's tailnet key (`tag:imp`)                                  | `bun run ops:up` mints a new one after expiry and writes it to `imp-tailscale-authkey`                                                                                                                                                                             |
| a secret in impd that `infra/impd/` declares                   | an [apply by hand](#apply-by-hand) from `main`. Its step 1 reports the secret's update as drift, because the item changed: expect that one update and nothing else, then go on                                                                                     |
| impd's identity keys, after a rotation in impd                 | an [apply by hand](#apply-by-hand) from `main`. Its step 1 reports the `boxxy-issuers` and `pepys-imp-issuers` ConfigMaps' replacement and the rollout of boxxy and pepys ingest as drift, because impd serves new keys: expect those and nothing else, then go on |
| Grafana's MCP token (`agents` vault, `grafana-mcp`)            | `bun run ops:up -- --replace 'urn:pulumi:prod::geoff-cloud::grafana:oss/serviceAccountToken:ServiceAccountToken::mcp-viewer'`, with `GRAFANA_MCP_OP_TOKEN` set as below; the MCP server reads the new token at its next connect                                    |

The apply copies Grafana's MCP token into the `grafana-mcp` item only when `GRAFANA_MCP_OP_TOKEN`
holds a 1Password service account token that writes the `agents` vault. Without it, the apply skips
the copy and prints `grafana-mcp-token-to-1password: skipped`. After an apply that skipped it, such
as a run of the apply job, set the variable and copy the token again:

```sh
bun run ops:up -- --replace 'urn:pulumi:prod::geoff-cloud::command:local:Command::grafana-mcp-token-to-1password'
```

Run it as an [apply by hand](#apply-by-hand). Expect `+-1 replaced` and no `skipped` line.

A rotation of the atc daemon's gateway or imp token needs `systemctl restart atc-daemon` on the
host, because the daemon reads copies of the token files made when it starts
([credential issuers and stores](../architecture/network/identity-and-credentials.md#credential-issuers-and-stores)).

### Install impd's tunnel token

The `cloudflared-impz` service on the host connects the tunnel that carries `impz.geoff.cloud`, and
reads the tunnel's token from `/var/lib/imp-host/secrets/impd-mcp-tunnel-token`. The token is the
`impdMCPTunnelToken` stack output. Install it after the first apply of the tunnel, after a replace
of the tunnel and after a host reinstall. If you rotated the token in Cloudflare, first run
`pulumi refresh --stack prod` from `infra/` under `op run --env-file=../.env`, because a preview
never saves what it reads and the output keeps the old token until a refresh. The command sends the
token over SSH's stdin, so it never reaches a terminal or a command line. The host writes the file
only when the token is not empty:

```bash
(cd infra && op run --env-file=../.env -- pulumi stack output --stack prod --show-secrets impdMCPTunnelToken) \
  | bun run ops:host -- 'mountpoint -q /var/lib/imp-host/secrets && t=$(tr -d "\n") && [ -n "$t" ] && printf %s "$t" | install -m 400 /dev/stdin /var/lib/imp-host/secrets/impd-mcp-tunnel-token && systemctl restart cloudflared-impz && systemctl is-active cloudflared-impz'
```

Expect `active`. Until you install the token, `impz.geoff.cloud` answers with Cloudflare's error
page.

## Reinstall the host

Follow [the reinstall runbook](./reinstall-geoffcloud.md). It wipes `vda` only; imp's pool on `vdb`
survives.

## Recover

To restore imps, impd's database, the host, the root disk or the cluster, follow
[the restore runbook](./restore-geoff-cloud.md). The atc gateway has
[its own backup and restore runbook](./atc-gateway-backup-restore.md).
