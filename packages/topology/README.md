**@zgeoff/cloud-topology** exports geoff.cloud's shared settings, network exposure registry, and
their TypeScript types.

## Install

Run `bun install` from the root of [zgeoff/cloud](https://github.com/zgeoff/cloud) with the Bun
version in `.bun-version`. The package is private to that workspace.

## Usage

Read a shared setting from your TypeScript code in the workspace.

```ts
import { topology } from '@zgeoff/cloud-topology';

const apiPort = topology.k3s.apiPort;
```

## Change shared topology data

1. Edit shared settings in `constants.json` and read them from that file wherever you use them. Put
   other data shared by the host, Pulumi and scripts in its own file in `packages/topology/`. Keep
   version pins with the tools that update them. Put schemas for data that Pulumi passes to scripts
   in `packages/topology/` so both use the same contract.
2. When you change a route or port tracked in `exposure.json`, update its entry and run
   `bun run docs:exposure` from the repo root. Review the regenerated
   [exposure reference](../../docs/reference/exposure.md).
3. Run `bun run check:topology` from the repo root. Fix mismatched copies or a stale exposure
   reference when the check reports either problem.

Use the repo root as the Nix flake source with `path:.?dir=nixos` because the flake reads the JSON
in `packages/topology/` beside `nixos/`. Run `bun run test:nixos` from the repo root with Docker.
Use a machine with KVM for checks that boot a VM.

## Documentation

See [Network traffic](../../docs/architecture/network/traffic.md) for the exposure registry and
[Host switches](../../docs/architecture/deployment/host-switches.md) for the NixOS checks.
