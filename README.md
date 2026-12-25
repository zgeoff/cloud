<div align="center">
  <h1>cloud</h1>

  <p>
    <a href="https://github.com/zgeoff/cloud/actions/workflows/main.yml"><img src="https://github.com/zgeoff/cloud/actions/workflows/main.yml/badge.svg?branch=main" alt="Main workflow status"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  </p>

  <p>
    <a href="./docs/README.md">Documentation</a> •
    <a href="./docs/architecture/overview.md">Architecture overview</a> •
    <a href="./docs/runbooks/prod-apply.md#preview-a-change-before-merging">Preview a change</a>
  </p>
</div>

**cloud** is the whole of `geoff.cloud`, a private cloud on a tailnet. One VM runs NixOS, k3s and
[impz](https://github.com/zgeoff/impz), and everything on it is code in this repo.

## What runs here

- [atc](https://github.com/zgeoff/atc) and its coding agents, whose sessions can share an imp
- [nixie](https://github.com/zgeoff/nixie), the assistant
- [pepys](https://github.com/zgeoff/pepys) and the [boxxy](https://github.com/zgeoff/boxxy) server
- [stickybeak](https://github.com/zgeoff/stickybeak), which deploys previews of commits
- [files.geoff.cloud](./docs/architecture/data/uploaded-files.md), and a
  [preview](./docs/architecture/compute/preview-lifecycle.md) for eligible pull requests

## Work on it

```sh
bun install
bun run sdk:build

bun run preview
bun run drift
```

Check the
[production access requirements](./docs/runbooks/prod-apply.md#preview-a-change-before-merging).
[Review the production plan](./docs/runbooks/prod-apply.md#preview-a-change-before-merging) before
merging.

## Run it

```sh
bun run ops:switch-host
bun run ops:cancel-prod-lock -- --dry-run --yes
```

Preview any [operator command](./scripts/ops.ts) with `--dry-run`.

## Features

- **[Every change is a PR](./docs/architecture/overview.md#deployments-and-health):** one Pulumi
  program declares the cloud and the cluster, and one NixOS flake declares the host.
- **[Private by default](./docs/architecture/network/traffic.md#public-https):** give each public
  route a reason and a line in the [exposure registry](./docs/reference/exposure.md).
- **[Production drift checks](./docs/runbooks/prod-apply.md#resolve-production-drift):** a timer on
  the host reports drift, except on Onidel and Kubernetes resources.
- **[Build before switching](./docs/architecture/deployment/host-switches.md#the-active-system):**
  the host activates a system only after it builds.
- **[An Onidel provider](./provider/README.md):** nobody else had written one, so this repo has a
  Pulumi provider in Go.
- **[Silence is an alert](./docs/architecture/operations/health-and-alerts.md):** Prometheus alerts
  when reachability probe results go missing.

## Documentation

Read [docs/](./docs/README.md) for the architecture and the runbooks, and [AGENTS.md](./AGENTS.md)
for the checks and the rules for working in this repo.
