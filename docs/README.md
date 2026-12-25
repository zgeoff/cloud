# Documentation

## Architecture

- See how the [host, cluster and services fit together](./architecture/overview.md).

### Compute

- Follow a [coding session](./architecture/compute/coding-sessions.md) from the gateway to checkout
  and guest launch.
- See how atc
  [chooses a Git clone source and gets the requested commit](./architecture/compute/git-clone-sources.md).
- See how the host [shares and reserves memory for guests](./architecture/compute/guest-memory.md).
- Trace [model requests and spending limits](./architecture/compute/model-spend.md) in production
  and previews.
- Follow a [pull request preview](./architecture/compute/preview-lifecycle.md) from the webhook
  through boot and sleep to the close of the pull request.

### Data

- Find [what you can recover from each backup](./architecture/data/backup-and-recovery.md) and which
  data and keys to keep together.
- Trace
  [GitHub deliveries, session telemetry and boxxy facts through Pepys](./architecture/data/event-ingest-and-queries.md).
- Find [who owns each ZFS dataset](./architecture/data/host-storage.md) and what happens when a
  mount fails.
- See how the
  [file service serves uploads, enforces expiry and cleans up interrupted writes](./architecture/data/uploaded-files.md).

### Deployment

- See how [guests get their boot images](./architecture/deployment/guest-images.md) and how the host
  promotes and retains agent images.
- Follow a [host switch](./architecture/deployment/host-switches.md) from a clean `main` to the
  active NixOS build and deployed tag.
- See where the plan guard and the locks fit in a
  [production Pulumi apply](./architecture/deployment/pulumi-applies.md).
- Follow [release and image pins](./architecture/deployment/release-pins.md) from a build or
  upstream release to a deployment.

### Network

- Find
  [who issues credentials, grants access and verifies callers](./architecture/network/identity-and-credentials.md).
- Trace [network traffic](./architecture/network/traffic.md) through tunnels, firewalls, relays and
  pod policies.

### Operations

- Find
  [what health checks detect and where alerts go](./architecture/operations/health-and-alerts.md).

## Design

- Read the [observability rework](./design/observability-rework/README.md), which rebuilds alerting
  so that agents hear every alert first.

## Reference

- Look up [public routes and ports](./reference/exposure.md) in the table generated from the
  exposure registry.

## Runbooks

- [Build, check, switch or roll back the agent image](./runbooks/agent-image.md).
- [Roll out, smoke-test, back up or restore the atc gateway](./runbooks/atc-gateway.md).
- [Deploy boxxy](./runbooks/boxxy.md), manage access, or restore its state.
- [Copy the encrypted cloud datasets to the home server](./runbooks/home-copy.md), check the copy,
  or restore from it.
- [Map an imp to a boxxy caller](./runbooks/boxxy-imp-door.md), so the agent in it calls boxxy.
- [Enable the files service route](./runbooks/files.md), rotate tokens, or restore files.
- [Check and switch the host or upgrade imp](./runbooks/host-switches.md).
- [Update the home server](./runbooks/home-server.md), or give a machine access to its imps.
- [Reinstall the home server](./runbooks/home-server-reinstall.md) and keep its data pools.
- [Get a repo back from the GitHub mirror](./runbooks/github-mirror.md), or check that the mirror is
  current.
- [Check, restore or prune the PC's backups](./runbooks/pc-backup.md) on the home server.
- [Back up or restore the host state](./runbooks/host-state-backup.md) that no other backup covers,
  or find why its backup is missing.
- [Assess a leak and revoke exposed access](./runbooks/leak-response.md).
- [Operate the model gateway](./runbooks/model-gateway.md), manage model routes and tokens, or
  adjust a spending cap.
- [Deploy nixie](./runbooks/nixie.md), change secrets, or back up and restore its state.
- [Check logs, metrics and alerts](./runbooks/observe.md) or troubleshoot common failures.
- [Install the OVH server](./runbooks/ovh-server.md) from rescue mode, or reinstall it and keep its
  data pool.
- [Set up and check 1Password Connect for imps](./runbooks/onepassword-connect.md) or rotate its
  credentials.
- [Deploy Pepys](./runbooks/pepys.md), manage API access, trace session telemetry, or check and
  restore backups.
- [Set up pull request previews](./runbooks/preview.md), enable them for a repo or check a failed
  preview.
- [Preview and apply changes to production](./runbooks/prod-apply.md), resolve drift, or rotate
  stack credentials and the GHCR pull token.
- [Replace a drive](./runbooks/replace-a-drive.md) of the host, or change the system while one is
  missing.
- [Go back to the Onidel VM](./runbooks/onidel-vm.md) after a loss that nothing else covers.
- [Restore imps, recover a lost pool or rebuild the cluster](./runbooks/restore-geoff-cloud.md).
- [Deploy stickybeak](./runbooks/stickybeak.md), give a repo previews, or let an agent in an imp
  call its API.
- [Create the encrypted cloud datasets](./runbooks/tank-cloud.md) or grow the cluster volume. If the
  key fails to load, restore it.
