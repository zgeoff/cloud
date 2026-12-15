// This file imports nothing outside Bun, because the release workflows run it without node_modules.
import type { ReleaseRecord } from './release-registry.ts';

// the images that this repository builds and pins, which the main run's pin job pins by pull request
export const cloudImagesRecord: ReleaseRecord = {
  name: 'cloud-images',
  repo: 'zgeoff/cloud',
  tagPrefix: '',
  source: {
    kind: 'published-images',
    images: [
      {
        image: 'cloud-files',
        reference: 'FILES_IMAGE',
        inputs: [
          'packages/files',
          'images/files',
          'images/atc-gateway/versions.env',
          'scripts/write-files-image-context.sh',
          'bun.lock',
          '.bun-version',
        ],
      },
      {
        image: 'cloud-pepys',
        reference: 'PEPYS_IMAGE',
        inputs: [
          'deploy/pepys/*.ts',
          'deploy/pepys/package.json',
          'deploy/pepys/bunfig.toml',
          'deploy/pepys/bun.lock',
          'deploy/pepys/tsconfig.json',
          'deploy/pepys/ingest-routes.json',
          'images/pepys',
          'images/atc-gateway/versions.env',
          'scripts/write-pepys-image-context.sh',
          'scripts/fetch-pepys-release.sh',
          'scripts/check-pepys-routes.ts',
          'scripts/build-pepys-route-table.ts',
          '.bun-version',
        ],
      },
      {
        image: 'cloud-boxxy',
        reference: 'BOXXY_IMAGE',
        inputs: [
          'deploy/boxxy/server.ts',
          'deploy/boxxy/src',
          'deploy/boxxy/package.json',
          'deploy/boxxy/bun.lock',
          'deploy/boxxy/bunfig.toml',
          'images/boxxy',
          'images/agent/noslop',
          'images/agent/Dockerfile',
          'scripts/write-boxxy-image-context.sh',
          '.bun-version',
        ],
      },
    ],
  },
  pins: [
    {
      id: 'files-image',
      title: 'the files image (`infra/Pulumi.prod.yaml`)',
      lines: [
        {
          file: 'infra/Pulumi.prod.yaml',
          pattern: String.raw`^ +image: ghcr\.io\/zgeoff\/cloud-files:(?<tag>[0-9a-f]{40})@(?<digest>sha256:[0-9a-f]{64})$`,
          parts: {
            tag: { kind: 'image-tag', image: 'cloud-files' },
            digest: { kind: 'digest', image: 'cloud-files' },
          },
        },
      ],
    },
    {
      id: 'pepys-image',
      title: 'the pepys image (`infra/Pulumi.prod.yaml`)',
      lines: [
        {
          file: 'infra/Pulumi.prod.yaml',
          pattern: String.raw`^ +image: ghcr\.io\/zgeoff\/cloud-pepys:(?<tag>\d+\.\d+\.\d+-[0-9a-f]{12})@(?<digest>sha256:[0-9a-f]{64})$`,
          parts: {
            tag: { kind: 'image-tag', image: 'cloud-pepys' },
            digest: { kind: 'digest', image: 'cloud-pepys' },
          },
        },
      ],
    },
    {
      id: 'boxxy-image',
      title: 'the boxxy image (`infra/Pulumi.prod.yaml`)',
      lines: [
        {
          file: 'infra/Pulumi.prod.yaml',
          pattern: String.raw`^ +image: ghcr\.io\/zgeoff\/cloud-boxxy:(?<tag>[0-9a-f]{40})@(?<digest>sha256:[0-9a-f]{64})$`,
          parts: {
            tag: { kind: 'image-tag', image: 'cloud-boxxy' },
            digest: { kind: 'digest', image: 'cloud-boxxy' },
          },
        },
      ],
    },
  ],
  rollout:
    'The `release` job of the `Main` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (`docs/runbooks/prod-apply.md`).',
};
