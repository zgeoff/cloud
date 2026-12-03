# Documentation

## Architecture

Read [the overview](./architecture/overview.md) for the whole estate on one page: the path of a
public call, the path of a change, the topology and the data.

- [Infrastructure as code](./architecture/infrastructure-as-code.md): the Pulumi program, its
  providers, drift, the apply job and the guards.
- [Secrets](./architecture/secrets.md): how each secret reaches its user, the encryption at rest and
  its accepted risks, and what 1Password cannot restore.
- Host:
  - [The host](./architecture/host/host.md): NixOS, the disks, the services, and how a switch builds
    before it activates.
  - [imp on the host](./architecture/host/imp.md): impd's container, its DNS, and the copy and
    restore of its database.
- Network:
  - [The tailnet](./architecture/network/tailnet.md): the policy file, the tags and their grants,
    SSH.
  - [Firewalls](./architecture/network/firewalls.md): the cloud firewall and the host's nftables
    tables.
  - [Public ingress](./architecture/network/public-ingress.md): the Cloudflare tunnels, the host's
    TLS front, and the public routes through them.
- Workloads:
  - [The atc gateway](./architecture/workloads/atc-gateway.md): the gateway, its daemons, its state
    and its backup.
  - [1Password Connect](./architecture/workloads/onepassword-connect.md): how a granted imp reads
    the vault through a host relay.
  - [nixie](./architecture/workloads/nixie.md): the assistant, its secrets, its definitions, its
    route on the tailnet, and its backup.
  - [The agent image](./architecture/workloads/agent-image.md): what sessions run on, and how it is
    built and pinned.
  - [Previews](./architecture/workloads/preview.md): one imp per pull request, behind a tailnet
    link, and the signed webhook that posts it.
  - [The files service](./architecture/workloads/files.md): token-gated uploads, public reads by
    link, the type rules for serving, expiry and the backup.
  - [pepys](./architecture/workloads/pepys.md): the data hub's stores, ingest, host and API, its one
    public route, and the bucket backup.
  - [The boxxy server](./architecture/workloads/boxxy.md): its two listeners, the broker's path to
    the worker listener, its configuration, the caller proof and the backup.
  - [The git mirror](./architecture/workloads/git-mirror.md): the host's mirrors of public GitHub
    repos, the service that names each clone source, and `git daemon` for imps.
  - [Observability](./architecture/workloads/observability.md): metrics, logs, probes, alerts and
    the check from the edge.

## Reference

- [Exposure](./reference/exposure.md): every public route and port, generated from the exposure
  registry.

## Runbooks

- [Development](./runbooks/development.md): set up a machine and run a first preview.
- [Workflows](./runbooks/workflows.md): change infrastructure, switch the host, upgrade imp, rotate
  a credential.
- [Operator verbs](./runbooks/ops.md): the `bun run ops:<verb>` scripts, what each wraps, and its
  preconditions.
- [Observe](./runbooks/observe.md): Grafana, logs, metrics, the external health check, and Discord
  alerts.
- [The prod apply job](./runbooks/prod-apply.md): set up the job, read a run, answer a held one.
- [The scheduled drift check](./runbooks/drift-check.md): the host's daily check, its credentials, a
  run by hand, and how to answer drift.
- [Troubleshooting](./runbooks/troubleshooting.md): known failures, by message or symptom.
- [Reinstall geoffcloud](./runbooks/reinstall-geoffcloud.md): reinstall the host as NixOS.
- [tank/cloud](./runbooks/tank-cloud.md): create the encrypted datasets, and restore their key.
- [Switch imp to Podman](./runbooks/imp-podman-switch.md): move geoffcloud from imp 5 on Docker to
  imp 6 on Podman, and roll back.
- [Restore geoff.cloud](./runbooks/restore-geoff-cloud.md): recover imps, impd's database, the host
  or the cluster.
- [Recover a lost disk](./runbooks/lost-disk.md): recover from the loss of `vda`, `vdb` or both.
- [Leak response](./runbooks/leak-response.md): what a leaked snapshot, account, backup or disk
  exposes, and what to revoke.
- [Restore drill](./runbooks/restore-drill.md): restore impd's database and hq on a scratch VM, with
  their measured times, and the untested root-disk snapshot restore.
- [atc gateway backup and restore](./runbooks/atc-gateway-backup-restore.md): back up and restore
  the gateway's state.
- [atc gateway smoke spawn](./runbooks/atc-gateway-smoke.md): spawn a Claude session through the
  gateway onto an imp and check its first turn.
- [The GHCR pull token](./runbooks/ghcr-pull-token.md): rotate the token k3s pulls the private
  images with, and check a pull.
- [Agent image](./runbooks/agent-image.md): build, check, switch or roll back the agent image.
- [1Password Connect](./runbooks/onepassword-connect.md): set up, rotate or debug Connect for imps.
- [nixie](./runbooks/nixie.md): add nixie's images and secrets to impd, change a secret, deploy,
  enrol a device, back up and restore, renew the certificate.
- [The model gateway](./runbooks/model-gateway.md): set up the control token, read the status, raise
  a period past its cap, clear the lost mark.
- [nixie's backup](./runbooks/nixie-backup.md): back up nixie now, read the repositories, purge a
  forgotten item, test a restore.
- [The files service](./runbooks/files.md): deploy files.geoff.cloud, upload a file, upgrade, revoke
  a token, back up, restore and check a restore.
- [pepys: deploy and release](./runbooks/pepys.md): deploy pepys the first time, and bump its
  release.
- [pepys: telemetry from sessions](./runbooks/pepys-telemetry.md): let Claude and Codex sessions
  send their telemetry to pepys ingest, and rotate its token.
- [pepys: the API's public route and its clients](./runbooks/pepys-api.md): turn on the API's public
  route, enroll the owner's passkey, and add or remove an MCP client.
- [pepys: the backup](./runbooks/pepys-backup.md): give the backup its Garage key, and back up now.
- [The boxxy server](./runbooks/boxxy.md): deploy the server, add a trust document, upgrade, rotate
  a token, back up and restore.
- [Release check](./runbooks/release-check.md): the bump pull requests for new atc, imp, nixie,
  pepys, boxxy CLI, auto-mode and noslop releases, when they merge on their own, and the app they
  run as.
- [Previews](./runbooks/preview.md): set up the preview service, opt a repository in, check a
  preview live.
- [imp's e2e nodes](./runbooks/imp-e2e-tailnet.md): where imp's end-to-end suites run, and how to
  check that the production tailnet holds none of their nodes.

Planned work and open choices live in Linear.
