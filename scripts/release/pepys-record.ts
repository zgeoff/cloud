// This file imports nothing outside Bun, because the release workflows run it without node_modules.
import type { ReleaseRecord } from './release-registry.ts';

const version = { kind: 'version' } as const;

// every @pepys package that deploy/pepys/package.json depends on
const packageNames = [
  '@pepys/api',
  '@pepys/cli',
  '@pepys/ingest',
  '@pepys/kit',
  '@pepys/source-github',
  '@pepys/source-telemetry',
];

export const pepysRecord: ReleaseRecord = {
  name: 'pepys',
  repo: 'zgeoff/pepys',
  tagPrefix: 'v',
  source: { kind: 'sha256sums' },
  mergeZeroMinors: true,
  pins: [
    {
      id: 'pepys-host',
      title: 'the pepys host binary in the cloud-pepys image (`images/pepys/versions.env`)',
      lines: [
        {
          file: 'images/pepys/versions.env',
          pattern: String.raw`^PEPYS_RELEASE=v(?<version>\d+\.\d+\.\d+)$`,
          parts: { version },
        },
        {
          file: 'images/pepys/versions.env',
          pattern: String.raw`^PEPYS_HOST_ASSET_SHA256=(?<sum>[0-9a-f]{64})$`,
          parts: {
            sum: {
              kind: 'sum',
              asset: {
                file: 'images/pepys/versions.env',
                pattern: String.raw`^PEPYS_HOST_ASSET=(?<asset>.+)$`,
              },
            },
          },
        },
      ],
    },
    {
      id: 'pepys-packages',
      title: 'the pepys packages in the cloud-pepys image (`deploy/pepys/package.json`)',
      lines: packageNames.map((name) => ({
        file: 'deploy/pepys/package.json',
        pattern: String.raw`^ {4}"${name}": "(?<version>\d+\.\d+\.\d+)",?$`,
        parts: { version },
      })),
      lock: { kind: 'bun-lock', packageNames, lockFile: 'deploy/pepys/bun.lock' },
    },
  ],
  rollout:
    'The `Main` run publishes the cloud-pepys image and opens the pull request that pins its digest. Check the rollout (`docs/runbooks/pepys.md#roll-out-a-release`).',
};
