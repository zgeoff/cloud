# Documentation

## Architecture

- [Overview](./architecture/overview.md) maps request paths, workloads, stores and deployment rules.
- [Network traffic](./architecture/network/traffic.md) traces requests through tunnels, firewalls, relays and pod policies.
- [Identity and credentials](./architecture/network/identity-and-credentials.md) explains who issues credentials, grants access and verifies callers.
- [Health and alerts](./architecture/operations/health-and-alerts.md) explains what each check can detect and how operators hear about failures.
- [Release pins](./architecture/deployment/release-pins.md) follows releases and built images into pin pull requests and deployment inputs.
- [Production Pulumi applies](./architecture/deployment/pulumi-applies.md) explains the plan guard, drift checks, locks and deployed revision.
- [Host switches](./architecture/deployment/host-switches.md) follows a checked commit into the active NixOS build and deployed host tag.
- [Guest images](./architecture/deployment/guest-images.md) explains how guests get their boot images and how the host promotes and retains agent images.
- [Coding sessions](./architecture/compute/coding-sessions.md) follows a session from the gateway through workspace checkout and guest launch.
- [Git clone sources](./architecture/compute/git-clone-sources.md) explains when a session can clone from a mirror and how it gets the requested commit.
- [Pull request previews](./architecture/compute/preview-lifecycle.md) follows a preview from webhook through boot, sleep and close.
- [Guest memory](./architecture/compute/guest-memory.md) explains how fixed and elastic guests share memory and how the host reserves capacity.
- [Model spend](./architecture/compute/model-spend.md) follows brokered model calls to the proxies that enforce production and preview caps.
- [Host storage](./architecture/data/host-storage.md) explains who owns each ZFS dataset and what happens when a mount fails.
- [Backup and recovery](./architecture/data/backup-and-recovery.md) explains what each backup recovers and which data and keys must stay together.
- [Event ingest and queries](./architecture/data/event-ingest-and-queries.md) follows GitHub deliveries, session telemetry and boxxy facts through Pepys.
- [Uploaded files](./architecture/data/uploaded-files.md) explains how uploads become readable, expire and recover after an interrupted write.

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
