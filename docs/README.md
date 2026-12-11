# Documentation

## Architecture

- See how the [host, cluster and services fit together](./architecture/overview.md).

### Compute

- Follow a [coding session](./architecture/compute/coding-sessions.md) from the gateway to checkout and guest launch.
- See how atc [chooses a Git clone source and gets the requested commit](./architecture/compute/git-clone-sources.md).
- See how the host [shares and reserves memory for guests](./architecture/compute/guest-memory.md).
- Trace [model requests and spending limits](./architecture/compute/model-spend.md) in production and previews.
- Follow a [pull request preview](./architecture/compute/preview-lifecycle.md) from webhook to boot, sleep and close.

### Data

- Find [what you can recover from each backup](./architecture/data/backup-and-recovery.md) and which data and keys to keep together.
- Trace [GitHub deliveries, session telemetry and boxxy facts through Pepys](./architecture/data/event-ingest-and-queries.md).
- Find [who owns each ZFS dataset](./architecture/data/host-storage.md) and what happens when a mount fails.
- See how the [file service makes uploads available, handles expiry and cleans up interrupted writes](./architecture/data/uploaded-files.md).

### Deployment

- See how [guests get their boot images](./architecture/deployment/guest-images.md) and how the host promotes and retains agent images.
- Follow a [host switch](./architecture/deployment/host-switches.md) from the checked commit to the active NixOS build and deployed tag.
- See how [production Pulumi applies](./architecture/deployment/pulumi-applies.md) use plan guards, drift checks and locks.
- Follow [release and image pins](./architecture/deployment/release-pins.md) from a build or upstream release to a deployment.

### Network

- Find [who issues credentials, grants access and verifies callers](./architecture/network/identity-and-credentials.md).
- Trace [network traffic](./architecture/network/traffic.md) through tunnels, firewalls, relays and pod policies.

### Operations

- Find [what health checks detect and where alerts go](./architecture/operations/health-and-alerts.md).

## Reference

- Look up [public routes and ports](./reference/exposure.md) in the table generated from the exposure registry.

## Runbooks

- [Build, check, switch or roll back the agent image](./runbooks/agent-image.md).
- [Back up or restore the atc gateway](./runbooks/atc-gateway-backup-restore.md).
- [Smoke-test the atc gateway](./runbooks/atc-gateway-smoke.md) by spawning a session and checking its first turn.
- [Deploy and maintain boxxy](./runbooks/boxxy.md), manage access, or back up and restore its state.
- [Set up a checkout and run your first preview](./runbooks/development.md).
- [Run the drift check and respond to drift](./runbooks/drift-check.md).
- [Deploy and maintain the files service](./runbooks/files.md), rotate tokens, or back up and restore files.
- [Rotate the GHCR pull token](./runbooks/ghcr-pull-token.md) and check that k3s can pull an image.
- [Assess a leak and revoke exposed access](./runbooks/leak-response.md).
- [Recover from a lost disk](./runbooks/lost-disk.md) or rehearse recovery on a scratch VM.
- [Operate the model gateway](./runbooks/model-gateway.md), manage model routes and tokens, or adjust a spending cap.
- [Deploy and operate nixie](./runbooks/nixie.md), manage secrets and devices, or renew its certificate.
- [Back up nixie](./runbooks/nixie-backup.md), inspect backup repositories, purge an item or test a restore.
- [Check logs, metrics and alerts](./runbooks/observe.md) or troubleshoot common failures.
- [Set up and check 1Password Connect for imps](./runbooks/onepassword-connect.md) or rotate its credentials.
- [Open the Pepys API's public route and manage its clients](./runbooks/pepys-api.md).
- [Set up and run the Pepys backup](./runbooks/pepys-backup.md).
- [Trace session telemetry to Pepys](./runbooks/pepys-telemetry.md), find out why a query returns no results or rotate an ingest credential.
- [Set up pull request previews](./runbooks/preview.md), enable them for a repo or check a failed preview.
- [Apply changes to production](./runbooks/prod-apply.md), respond to a held run or find an operator command.
- [Review automated release bumps or pin a release by hand](./runbooks/release-check.md), including Pepys releases.
- [Reinstall NixOS on the geoffcloud root disk](./runbooks/reinstall-geoffcloud.md) and check the surviving cluster and pool.
- [Restore imps, impd's database, the host or the cluster](./runbooks/restore-geoff-cloud.md).
- [Create the encrypted cloud datasets](./runbooks/tank-cloud.md), grow the cluster volume or restore the key if it fails to load.
- [Change infrastructure, switch the host, upgrade imp or rotate a credential](./runbooks/workflows.md).
