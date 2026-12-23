// This file imports nothing outside Bun, because the release workflows run it without node_modules.
import type { ReleaseRecord } from './release-registry.ts';

const version = { kind: 'version' } as const;

// imp's releases pin the host, the guest image and the Pulumi provider with its plugin
export const impRecord: ReleaseRecord = {
  name: 'imp',
  repo: 'zgeoff/impz',
  tagPrefix: 'v',
  source: { kind: 'image-digests', images: ['imp-host', 'imp-base'], assetDigests: true },
  mergeEveryRelease: true,
  pins: [
    // imp's NixOS module and the imp-host image move together
    {
      id: 'imp-host',
      title: "imp's NixOS module and the imp-host image (`nixos/`)",
      lines: [
        {
          file: 'nixos/hosts/geoffcloud/configuration.nix',
          pattern: String.raw`^ {4}image = "ghcr\.io\/zgeoff\/imp-host:(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)@(?<digest>sha256:[0-9a-f]{64})";$`,
          parts: { version, digest: { kind: 'digest', image: 'imp-host' } },
        },
        {
          file: 'nixos/flake.nix',
          pattern: String.raw`^ {6}url = "github:zgeoff\/impz\/(?<commit>[0-9a-f]+)";$`,
          parts: { commit: { kind: 'commit', length: 8 } },
        },
      ],
      lock: {
        kind: 'nix-flake-lock',
        flake: 'nixos',
        input: 'imp',
        lockFile: 'nixos/flake.lock',
      },
    },

    // the agent image builds on imp-base, and the host's preview service boots its imps from it
    {
      id: 'imp-base',
      title: 'the imp-base image (`images/agent/Dockerfile`)',
      lines: [
        {
          file: 'images/agent/Dockerfile',
          pattern: String.raw`^FROM ghcr\.io\/zgeoff\/imp-base:(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)@(?<digest>sha256:[0-9a-f]{64})$`,
          parts: { version, digest: { kind: 'digest', image: 'imp-base' } },
        },
        {
          file: 'nixos/hosts/geoffcloud/configuration.nix',
          pattern: String.raw`^ {4}impRegistryImage = "ghcr\.io\/zgeoff\/imp-base:(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)@(?<digest>sha256:[0-9a-f]{64})";$`,
          parts: { version, digest: { kind: 'digest', image: 'imp-base' } },
        },
      ],
    },

    // the drift check's plugin must match the @impz/pulumi package that infra pins, and
    // nixos/checks/drift-check.nix fails otherwise; Renovate leaves the package to this bump
    {
      id: 'imp-pulumi-plugin',
      title:
        "imp's Pulumi provider and its plugin for the drift check (`infra/package.json`, `nixos/packages/impz-pulumi-plugin.nix`)",
      repairsMismatch: true,
      lines: [
        {
          file: 'infra/package.json',
          pattern: String.raw`^ {4}"@impz\/pulumi": "(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)",?$`,
          parts: { version },
        },
        {
          file: 'nixos/packages/impz-pulumi-plugin.nix',
          pattern: String.raw`^ {2}version = "(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)";$`,
          parts: { version },
        },
        {
          file: 'nixos/packages/impz-pulumi-plugin.nix',
          pattern: String.raw`^ {2}sha256 = "(?<sum>[0-9a-f]{64})";$`,
          parts: {
            sum: { kind: 'sum', asset: 'pulumi-resource-impz-v{version}-linux-amd64.tar.gz' },
          },
        },
      ],
      lock: {
        kind: 'bun-lock',
        packageNames: ['@impz/pulumi'],
        lockFile: 'bun.lock',
      },
    },
  ],
  rollout:
    "The `Main` run copies impd's database, switches the host, and rolls both back when the checks after the switch fail (`docs/architecture/deployment/host-switches.md`). The host rebuilds the agent image on the new imp-base.",
};
