import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildRealProgramHandler } from '../src/test-utils/build-real-program-handler.ts';
import { buildStubBunInstall } from '../src/test-utils/build-stub-bun-install.ts';
import { buildStubNPMRegistry } from '../src/test-utils/build-stub-npm-registry.ts';
import { buildStubReleaseDocker } from '../src/test-utils/build-stub-release-docker.ts';
import { buildStubReleaseGH } from '../src/test-utils/build-stub-release-gh.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { createCloudCheckout } from '../src/test-utils/create-cloud-checkout.ts';
import { createNPMTarball } from '../src/test-utils/create-npm-tarball.ts';
import { createRestoreJobFiles } from '../src/test-utils/create-restore-job-files.ts';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { network } from '../src/test-utils/network.ts';
import { runReleaseBump } from './run-release-bump.ts';

async function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const pins = await Bun.file(new URL('../nix-image.sh', import.meta.url)).text();

  const nixImage = /^NIX_IMAGE='(?<image>[^']+)'$/mu.exec(pins)?.groups?.['image'] ?? '';

  return { printOut, printErr, nixImage };
}

test('it opens an atc bump that waits for review on a major release', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': `ARG ATC_VERSION=4.2.0\nARG ATC_SHA256=${'1'.repeat(64)}\n`,
    'nixos/packages/atc.nix': `let\n  version = "2.26.2";\n  sha256 = "${'2'.repeat(64)}";\nin\n`,
    'images/atc-gateway/versions.env': `ATC_RELEASE=@zgeoff/atc@2.27.0\nATC_ASSET=atc-gateway-linux-x64\nATC_ASSET_SHA256=${'3'.repeat(64)}\nGATEWAY_IMAGE_TAG=2.27.0\n`,
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [
          {
            tag: '@zgeoff/atc@5.0.0',
            assets: {
              SHA256SUMS: `${'4'.repeat(64)}  atc-linux-x64\n${'5'.repeat(64)}  atc-gateway-linux-x64\n`,
            },
          },
        ],
      },
    }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc', '5.0.0', '4.2.0', '2.26.2', '2.27.0'],
  );

  const stat = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'diff',
    '--stat=200',
    'main',
    'release-check/atc',
  ]);

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['pinned atc-agent 5.0.0\npinned atc-daemon 5.0.0\npinned atc-gateway 5.0.0\n'],
    ['https://github.com/zgeoff/cloud/pull/200\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(stat).toBe(
    'images/agent/Dockerfile           |  4 ++--\n images/atc-gateway/versions.env   |  6 +++---\n nixos/packages/atc.nix            |  4 ++--\n scripts/release/release-pins.json | 16 +++++++++++++++-\n 4 files changed, 22 insertions(+), 8 deletions(-)',
  );

  expect(
    stub.calls
      .filter((call) => call.argv[0] !== 'git')
      .map((call) => [call.argv.join(' '), call.stdin]),
  ).toStrictEqual([
    ['gh release download @zgeoff/atc@5.0.0 -R zgeoff/atc -p SHA256SUMS -O -', ''],
    [
      'gh pr list --repo zgeoff/cloud --head release-check/atc --state open --json number,url,autoMergeRequest,labels,headRefOid,isCrossRepository',
      '',
    ],
    [
      'gh label create update:major --repo zgeoff/cloud --force --color d73a4a --description a major release',
      '',
    ],
    [
      'gh label create needs-review --repo zgeoff/cloud --force --color d73a4a --description waits for a review before it merges',
      '',
    ],
    [
      'gh pr create --repo zgeoff/cloud --base main --head release-check/atc --title chore(atc): bump atc to 5.0.0 --body-file - --label update:major,needs-review',
      "Bumps atc to [5.0.0](https://github.com/zgeoff/atc/releases/tag/%40zgeoff/atc%405.0.0). The release check opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| the agent image (`images/agent/Dockerfile`) | 4.2.0 | 5.0.0 |\n| the host's atc daemon (`nixos/packages/atc.nix`) | 2.26.2 | 5.0.0 |\n| the atc-gateway images (`images/atc-gateway/versions.env`) | 2.27.0 | 5.0.0 |\n\nIt waits for a review, because:\n\n- it is a major release.\n\nAfter the merge: Rebuild the agent image (`docs/runbooks/agent-image.md`). The `Main` workflow publishes the gateway images and opens the pull request that pins their digests, which the `release` job of the `Main` workflow applies once it merges (`docs/runbooks/prod-apply.md`). Then switch the host (`docs/runbooks/host-switches.md`). Nothing checks that the deployed gateway runs the same atc major as the daemon pin.\n",
    ],
  ]);
});

test('it opens an imp patch bump that merges on its own', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'6'.repeat(64)}\n`,
    'nixos/flake.nix': '    imp = {\n      url = "github:zgeoff/impz/4211437b";\n    };\n',
    'nixos/flake.lock':
      '{"nodes":{"imp":{"locked":{"rev":"4211437b337cc691e4e7a24785ec7cc21db6dfc3"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'7'.repeat(64)}";\n`,
    'infra/package.json': '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.0"\n  }\n}\n',
    'nixos/packages/impz-pulumi-plugin.nix': `  version = "1.0.0";\n  sha256 = "${'a'.repeat(64)}";\n`,
    'bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@impz/pulumi": ["@impz/pulumi@1.0.0", "", {}, "sha512-old"],\n  },\n}\n',
  });

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/imp-host:1.0.1': `sha256:${'8'.repeat(64)}`,
      'ghcr.io/zgeoff/imp-base:1.0.1': `sha256:${'9'.repeat(64)}`,
    },
    lock: '{"nodes":{"imp":{"locked":{"rev":"c5bea94080fdde9e21e9720295c1ca727302662e"}}}}\n',
  });

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@impz/pulumi": ["@impz/pulumi@1.0.1", "", {}, "sha512-new"],\n  },\n}\n',
    }),
    buildStubReleaseGH({
      releases: {
        'zgeoff/impz': [
          {
            tag: 'v1.0.1',
            commit: 'c5bea94080fdde9e21e9720295c1ca727302662e',
            digests: {
              'pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz': `sha256:${'5'.repeat(64)}`,
            },
          },
        ],
      },
    }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['imp', '1.0.1', '1.0.0', '1.0.0', '1.0.0'],
  );

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['pinned imp-host 1.0.1\npinned imp-base 1.0.1\npinned imp-pulumi-plugin 1.0.1\n'],
    ['https://github.com/zgeoff/cloud/pull/200\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(
    stub.calls
      .filter((call) => call.argv[0] !== 'git')
      .map((call) => [call.argv.join(' '), call.stdin]),
  ).toStrictEqual([
    ['gh api repos/zgeoff/impz/commits/v1.0.1 --jq .sha', ''],
    [
      'docker buildx imagetools inspect ghcr.io/zgeoff/imp-host:1.0.1 --format {{json .Manifest}}',
      '',
    ],
    [
      'docker buildx imagetools inspect ghcr.io/zgeoff/imp-base:1.0.1 --format {{json .Manifest}}',
      '',
    ],
    ['gh api repos/zgeoff/impz/releases/tags/v1.0.1 --jq [.assets[] | {name, digest}]', ''],
    [
      `docker run --rm -v ${checkout.clone}/nixos:/src -w /src ${ctx.nixImage} sh -c nix --extra-experimental-features 'nix-command flakes' flake lock && chown ${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0} flake.lock`,
      '',
    ],
    ['bun install --lockfile-only', ''],
    [
      'gh pr list --repo zgeoff/cloud --head release-check/imp --state open --json number,url,autoMergeRequest,labels,headRefOid,isCrossRepository',
      '',
    ],
    [
      'gh label create update:patch --repo zgeoff/cloud --force --color 0e8a16 --description a patch release',
      '',
    ],
    [
      'gh label create auto-merge --repo zgeoff/cloud --force --color 0e8a16 --description merges on its own once its checks pass',
      '',
    ],
    [
      'gh pr create --repo zgeoff/cloud --base main --head release-check/imp --title chore(imp): bump imp to 1.0.1 --body-file - --label update:patch,auto-merge',
      "Bumps imp to [1.0.1](https://github.com/zgeoff/impz/releases/tag/v1.0.1). The release check opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| imp's NixOS module and the imp-host image (`nixos/`) | 1.0.0 | 1.0.1 |\n| the imp-base image (`images/agent/Dockerfile`) | 1.0.0 | 1.0.1 |\n| imp's Pulumi provider and its plugin for the drift check (`infra/package.json`, `nixos/packages/impz-pulumi-plugin.nix`) | 1.0.0 | 1.0.1 |\n\nIt merges on its own once every check on its head passes. A change to `nixos/` gets its NixOS checks on `main`, which the host switch waits for.\n\nAfter the merge: The `Main` run copies impd's database and switches the host, with the checks and the rollback that `docs/architecture/deployment/host-switches.md` describes. The host rebuilds the agent image on the new imp-base.\n",
    ],
  ]);
});

test('it opens a stickybeak major bump that merges on its own', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'infra/Pulumi.prod.yaml': `    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'1'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:${'2'.repeat(64)}\n`,
    'images/agent/Dockerfile': 'ARG STICKYBEAK_CLI_VERSION=0.1.0\n',
    'images/agent/stickybeak/package.json':
      '{\n  "dependencies": {\n    "@stickybeak/cli": "0.1.0"\n  }\n}\n',
    'images/agent/stickybeak/bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@stickybeak/cli": ["@stickybeak/cli@0.1.0", "", {}, "sha512-old"],\n  },\n}\n',
  });

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/stickybeak:1.0.0': `sha256:${'3'.repeat(64)}`,
      'ghcr.io/zgeoff/stickybeak-machine:1.0.0': `sha256:${'4'.repeat(64)}`,
    },
    lock: '',
  });

  const stub = buildStubRunner(
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@stickybeak/cli": ["@stickybeak/cli@1.0.0", "", {}, "sha512-new"],\n  },\n}\n',
    }),
    buildStubReleaseGH({
      releases: {
        'zgeoff/stickybeak': [
          { tag: 'v1.0.0', commit: 'c5bea94080fdde9e21e9720295c1ca727302662e' },
        ],
      },
    }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['stickybeak', '1.0.0', '0.1.0', '0.1.0'],
  );

  expect(status).toBe(0);

  expect(
    stub.calls.filter((call) => call.argv.includes('create')).map((call) => call.argv.join(' ')),
  ).toStrictEqual([
    'gh label create update:major --repo zgeoff/cloud --force --color d73a4a --description a major release',
    'gh label create auto-merge --repo zgeoff/cloud --force --color 0e8a16 --description merges on its own once its checks pass',
    'gh pr create --repo zgeoff/cloud --base main --head release-check/stickybeak --title chore(stickybeak): bump stickybeak to 1.0.0 --body-file - --label update:major,auto-merge',
  ]);
});

test('it locks the imp commit with the github token by name, never in an argv', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': `FROM ghcr.io/zgeoff/imp-base:1.0.0@sha256:${'6'.repeat(64)}\n`,
    'nixos/flake.nix': '    imp = {\n      url = "github:zgeoff/impz/4211437b";\n    };\n',
    'nixos/flake.lock':
      '{"nodes":{"imp":{"locked":{"rev":"4211437b337cc691e4e7a24785ec7cc21db6dfc3"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': `    image = "ghcr.io/zgeoff/imp-host:1.0.0@sha256:${'7'.repeat(64)}";\n`,
    'infra/package.json': '{\n  "dependencies": {\n    "@impz/pulumi": "1.0.1"\n  }\n}\n',
    'nixos/packages/impz-pulumi-plugin.nix': `  version = "1.0.1";\n  sha256 = "${'5'.repeat(64)}";\n`,
  });

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/imp-host:1.0.1': `sha256:${'8'.repeat(64)}`,
      'ghcr.io/zgeoff/imp-base:1.0.1': `sha256:${'9'.repeat(64)}`,
    },
    lock: '{"nodes":{"imp":{"locked":{"rev":"c5bea94080fdde9e21e9720295c1ca727302662e"}}}}\n',
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/impz': [
          {
            tag: 'v1.0.1',
            commit: 'c5bea94080fdde9e21e9720295c1ca727302662e',
            digests: {
              'pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz': `sha256:${'5'.repeat(64)}`,
            },
          },
        ],
      },
    }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
  );

  await runReleaseBump(
    {
      cwd: checkout.clone,
      env: { ...checkout.env, NIX_GITHUB_TOKEN: 'ghs_exampletoken' },
      run: stub.run,
      ...ctx,
    },
    ['imp', '1.0.1', '1.0.0', '1.0.0', '1.0.1'],
  );

  const flake = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'show',
    'release-check/imp:nixos/flake.nix',
  ]);

  expect(docker.nixConfigs).toStrictEqual(['access-tokens = github.com=ghs_exampletoken']);

  expect(stub.calls.flatMap((call) => call.argv)).not.toSatisfyAny((arg: string) =>
    arg.includes('ghs_exampletoken'),
  );

  expect(flake).toBe('imp = {\n      url = "github:zgeoff/impz/c5bea940";\n    };');
});

test.skipIf(getReleaseRecord('nixie').freezeReason !== undefined)(
  'it flags a nixie bump with the migrations of a release between, with the restore Job written beside the pins',
  async () => {
    const ctx = await setupTest();

    const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:5.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:5.0.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}
    webImage: ghcr.io/zgeoff/nixie-web:0.7.0@sha256:${'b'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'0'.repeat(64)}
`;

    const checkout = await createCloudCheckout({
      'scripts/release/release-pins.json': '{}\n',
      'infra/Pulumi.prod.yaml': stack,
      'package.json': '{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.0"\n  }\n}\n',
      'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
      'bun.lock':
        '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.0", "", {}, "sha512-old"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.0", "", {}, "sha512-old-kit"],\n  },\n}\n',
      ...(await createRestoreJobFiles(stack)),
    });

    const stub = buildStubRunner(
      buildStubBunInstall({
        lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@heynixie/contract": ["@heynixie/contract@0.7.2", "", {}, "sha512-new"],\n    "@heynixie/pulumi-k8s": ["@heynixie/pulumi-k8s@0.7.2", "", {}, "sha512-new-kit"],\n  },\n}\n',
      }),
      buildStubReleaseGH({
        releases: {
          'zgeoff/nixie': [
            {
              tag: 'v0.7.2',
              notes: `## Migrations\n\nThis release adds no migration since v0.7.1.\n\n## Images\n\n- \`ghcr.io/zgeoff/nixie-fetch@sha256:${'c'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie@sha256:${'d'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie-web@sha256:${'e'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie-backup@sha256:${'f'.repeat(64)}\`\n`,
            },
            {
              tag: 'v0.7.1',
              notes:
                '## Migrations\n\nThe migrations this release adds since v0.7.0, and whether v0.7.0 can read the schema each leaves.\n\n| Version | Migration | Readable by v0.7.0 |\n| ------- | --------- | ------------------ |\n| 10 | create the reminders table | yes |\n',
            },
            {
              tag: 'v0.7.0',
              notes: `## Migrations\n\nThis release adds no migration since v0.6.2.\n\n## Images\n\n- \`ghcr.io/zgeoff/nixie-fetch@sha256:${'c'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie@sha256:${'a'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie-web@sha256:${'b'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie-backup@sha256:${'0'.repeat(64)}\`\n`,
            },
            { tag: 'v0.6.2' },
          ],
        },
      }),
      buildRealProgramHandler(['git'], checkout.env),
      buildRealProgramHandler(['bun']),
    );

    const status = await runReleaseBump(
      { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
      ['nixie', '0.7.2', '0.7.0', '0.7.0', '0.7.0', '0.7.0'],
    );

    const stat = await checkout.git([
      `--git-dir=${checkout.origin}`,
      'diff',
      '--stat=200',
      'main',
      'release-check/nixie',
    ]);

    const manifest = await checkout.git([
      `--git-dir=${checkout.origin}`,
      'show',
      'release-check/nixie:package.json',
    ]);

    expect(status).toBe(0);

    expect(ctx.printOut.mock.calls).toStrictEqual([
      [
        'pinned nixie 0.7.2\npinned nixie-web 0.7.2\npinned nixie-backup 0.7.2\npinned nixie-contract 0.7.2\n',
      ],
      ['https://github.com/zgeoff/cloud/pull/200\n'],
    ]);

    expect(ctx.printErr.mock.calls).toStrictEqual([]);

    expect(stat).toBe(
      'bun.lock                          |  4 ++--\n deploy/nixie/restore-job.yaml     |  2 +-\n infra/Pulumi.prod.yaml            |  6 +++---\n infra/package.json                |  2 +-\n package.json                      |  2 +-\n scripts/release/release-pins.json | 18 +++++++++++++++++-\n 6 files changed, 25 insertions(+), 9 deletions(-)',
    );

    expect(manifest).toBe('{\n  "devDependencies": {\n    "@heynixie/contract": "0.7.2"\n  }\n}');

    expect(
      stub.calls
        .filter((call) => call.argv[0] !== 'git')
        .map((call) => [call.argv.join(' '), call.stdin]),
    ).toStrictEqual([
      [
        'gh release list -R zgeoff/nixie --exclude-drafts --exclude-pre-releases --limit 30 --json tagName',
        '',
      ],
      ['gh release view v0.7.0 -R zgeoff/nixie --json body', ''],
      ['gh release view v0.7.2 -R zgeoff/nixie --json body', ''],
      ['gh release view v0.7.1 -R zgeoff/nixie --json body', ''],
      [
        `bun ${join(import.meta.dir, '../../infra/cluster/write-restore-jobs.ts')} ${checkout.clone}`,
        '',
      ],
      ['bun install --lockfile-only', ''],
      [
        'gh pr list --repo zgeoff/cloud --head release-check/nixie --state open --json number,url,autoMergeRequest,labels,headRefOid,isCrossRepository',
        '',
      ],
      [
        'gh label create update:patch --repo zgeoff/cloud --force --color 0e8a16 --description a patch release',
        '',
      ],
      [
        'gh label create migrations --repo zgeoff/cloud --force --color d73a4a --description the release adds database migrations',
        '',
      ],
      [
        'gh label create needs-review --repo zgeoff/cloud --force --color d73a4a --description waits for a review before it merges',
        '',
      ],
      [
        'gh pr create --repo zgeoff/cloud --base main --head release-check/nixie --title chore(nixie): bump nixie to 0.7.2 --body-file - --label update:patch,migrations,needs-review',
        'Bumps nixie to [0.7.2](https://github.com/zgeoff/nixie/releases/tag/v0.7.2). The release check opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| nixie (`infra/Pulumi.prod.yaml`) | 0.7.0 | 0.7.2 |\n| nixie-web (`infra/Pulumi.prod.yaml`) | 0.7.0 | 0.7.2 |\n| the nixie-backup image (`infra/Pulumi.prod.yaml`) | 0.7.0 | 0.7.2 |\n| the nixie contract and Pulumi kit packages (`package.json`, `infra/package.json`) | 0.7.0 | 0.7.2 |\n\nIt waits for a review, because:\n\n- a release in the bump adds database migrations, which a revert does not undo.\n\nAfter the merge: The `release` job of the `Main` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (`docs/runbooks/prod-apply.md`). Check the deploy (`docs/runbooks/nixie.md`).\n',
      ],
    ]);
  },
);

test('it opens an auto mode patch bump that merges on its own', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': `ARG BOXXY_CLI_VERSION=0.2.0\nARG AUTO_MODE_VERSION=0.19.3\nARG AUTO_MODE_SHA256=${'d'.repeat(64)}\n`,
  });

  const tarball = await createNPMTarball({ name: 'auto-mode', version: '0.19.4' });

  network.use(...buildStubNPMRegistry({ 'auto-mode': { '0.19.4': { tarball } } }));

  const stub = buildStubRunner(
    buildStubReleaseGH({}),
    buildRealProgramHandler(['git', 'tar'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['auto-mode', '0.19.4', '0.19.3'],
  );

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['pinned auto-mode 0.19.4\n'],
    ['https://github.com/zgeoff/cloud/pull/200\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(
    stub.calls
      .filter((call) => call.argv[0] !== 'git' && call.argv[0] !== 'tar')
      .map((call) => [call.argv.join(' '), call.stdin]),
  ).toStrictEqual([
    [
      'gh pr list --repo zgeoff/cloud --head release-check/auto-mode --state open --json number,url,autoMergeRequest,labels,headRefOid,isCrossRepository',
      '',
    ],
    [
      'gh label create update:patch --repo zgeoff/cloud --force --color 0e8a16 --description a patch release',
      '',
    ],
    [
      'gh label create auto-merge --repo zgeoff/cloud --force --color 0e8a16 --description merges on its own once its checks pass',
      '',
    ],
    [
      'gh pr create --repo zgeoff/cloud --base main --head release-check/auto-mode --title chore(auto-mode): bump auto-mode to 0.19.4 --body-file - --label update:patch,auto-merge',
      'Bumps auto-mode to [0.19.4](https://github.com/zgeoff/auto-mode/releases/tag/auto-mode-v0.19.4). The release check opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| the agent image (`images/agent/Dockerfile`) | 0.19.3 | 0.19.4 |\n\nIt merges on its own once every check on its head passes. A change to `nixos/` gets its NixOS checks on `main`, which the host switch waits for.\n\nAfter the merge: Rebuild the agent image (`docs/runbooks/agent-image.md`). Gateway sessions load the new mod from `/opt/auto-mode/mods/auto-mode` once they start on the new image.\n',
    ],
  ]);
});

test('it pins the auto mode tarball sum that the registry serves', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': `ARG BOXXY_CLI_VERSION=0.2.0\nARG AUTO_MODE_VERSION=0.19.3\nARG AUTO_MODE_SHA256=${'d'.repeat(64)}\n`,
  });

  const tarball = await createNPMTarball({ name: 'auto-mode', version: '0.19.4' });

  network.use(...buildStubNPMRegistry({ 'auto-mode': { '0.19.4': { tarball } } }));

  const stub = buildStubRunner(
    buildStubReleaseGH({}),
    buildRealProgramHandler(['git', 'tar'], checkout.env),
  );

  await runReleaseBump({ cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx }, [
    'auto-mode',
    '0.19.4',
    '0.19.3',
  ]);

  const dockerfile = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'show',
    'release-check/auto-mode:images/agent/Dockerfile',
  ]);

  expect(dockerfile).toBe(
    `ARG BOXXY_CLI_VERSION=0.2.0\nARG AUTO_MODE_VERSION=0.19.4\nARG AUTO_MODE_SHA256=${new Bun.CryptoHasher('sha256').update(tarball).digest('hex')}`,
  );
});

test('it fails without a pull request when npm lacks the auto mode release', async () => {
  const ctx = await setupTest();

  network.use(...buildStubNPMRegistry({}));

  const stub = buildStubRunner(buildStubReleaseGH({}));

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['auto-mode', '0.19.4', '0.19.3'],
  );

  expect(status).toBe(1);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['the npm registry answered 404 for https://registry.npmjs.org/auto-mode/0.19.4\n'],
  ]);

  expect(stub.calls).toStrictEqual([]);
});

test('it refuses an auto mode tarball away from where the image fetches it', async () => {
  const ctx = await setupTest();

  network.use(
    ...buildStubNPMRegistry({
      'auto-mode': {
        '0.19.4': {
          tarball: new TextEncoder().encode('not fetched'),
          tarballURL: 'https://registry.example.invalid/auto-mode-0.19.4.tgz',
        },
      },
    }),
  );

  const stub = buildStubRunner(buildStubReleaseGH({}));

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['auto-mode', '0.19.4', '0.19.3'],
  );

  expect(status).toBe(1);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      "npm lists auto-mode 0.19.4's tarball at https://registry.example.invalid/auto-mode-0.19.4.tgz, not where the agent image fetches it\n",
    ],
  ]);

  expect(stub.calls).toStrictEqual([]);
});

test('it fails without a pull request when the release lacks its sums', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: { 'zgeoff/atc': [{ tag: '@zgeoff/atc@5.0.0' }] } }),
  );

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['atc', '5.0.0', '4.2.0', '2.26.2', '2.27.0'],
  );

  expect(status).toBe(1);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);
  expect(ctx.printErr.mock.calls).toStrictEqual([['release not found\n']]);

  expect(stub.calls.map((call) => call.argv.join(' '))).toStrictEqual([
    'gh release download @zgeoff/atc@5.0.0 -R zgeoff/atc -p SHA256SUMS -O -',
  ]);
});

test('it opens a codex minor bump that merges on its own, pinned at the asset digest', async () => {
  const ctx = await setupTest();

  const asset = 'codex-package-x86_64-unknown-linux-musl.tar.gz';

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': `ARG CODEX_VERSION=0.160.1\nARG CODEX_SHA256=${'1'.repeat(64)}\n`,
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'openai/codex': [
          { tag: 'rust-v0.172.0', digests: { [asset]: `sha256:${'a'.repeat(64)}` } },
        ],
      },
    }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['codex', '0.172.0', '0.160.1'],
  );

  const dockerfile = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'show',
    'release-check/codex:images/agent/Dockerfile',
  ]);

  expect(status).toBe(0);
  expect(ctx.printErr.mock.calls).toStrictEqual([]);
  expect(dockerfile).toBe(`ARG CODEX_VERSION=0.172.0\nARG CODEX_SHA256=${'a'.repeat(64)}`);

  expect(
    stub.calls
      .filter((call) => call.argv.join(' ').startsWith('gh pr create'))
      .map((call) => call.argv.join(' ')),
  ).toStrictEqual([
    'gh pr create --repo zgeoff/cloud --base main --head release-check/codex --title chore(codex): bump codex to 0.172.0 --body-file - --label update:minor,auto-merge',
  ]);
});

test('it opens a pepys 0.x minor bump that merges on its own, with the packages beside the host', async () => {
  const ctx = await setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/pepys/versions.env': `PEPYS_RELEASE=v0.6.4\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${'1'.repeat(64)}\n`,
    'deploy/pepys/package.json':
      '{\n  "dependencies": {\n    "@pepys/api": "0.6.4",\n    "@pepys/cli": "0.6.4",\n    "@pepys/ingest": "0.6.4",\n    "@pepys/kit": "0.6.4",\n    "@pepys/source-github": "0.6.4",\n    "@pepys/source-telemetry": "0.6.4"\n  }\n}\n',
    'deploy/pepys/bun.lock':
      '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@pepys/api": ["@pepys/api@0.6.4", "", {}, "sha512-old"],\n    "@pepys/cli": ["@pepys/cli@0.6.4", "", {}, "sha512-old"],\n    "@pepys/ingest": ["@pepys/ingest@0.6.4", "", {}, "sha512-old"],\n    "@pepys/kit": ["@pepys/kit@0.6.4", "", {}, "sha512-old"],\n    "@pepys/source-github": ["@pepys/source-github@0.6.4", "", {}, "sha512-old"],\n    "@pepys/source-telemetry": ["@pepys/source-telemetry@0.6.4", "", {}, "sha512-old"],\n  },\n}\n',
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/pepys': [
          {
            tag: 'v0.7.0',
            assets: { SHA256SUMS: `${'2'.repeat(64)}  pepys-host-linux-x64\n` },
          },
        ],
      },
    }),
    buildStubBunInstall({
      lock: '{\n  "lockfileVersion": 1,\n  "packages": {\n    "@pepys/api": ["@pepys/api@0.7.0", "", {}, "sha512-new"],\n    "@pepys/cli": ["@pepys/cli@0.7.0", "", {}, "sha512-new"],\n    "@pepys/ingest": ["@pepys/ingest@0.7.0", "", {}, "sha512-new"],\n    "@pepys/kit": ["@pepys/kit@0.7.0", "", {}, "sha512-new"],\n    "@pepys/source-github": ["@pepys/source-github@0.7.0", "", {}, "sha512-new"],\n    "@pepys/source-telemetry": ["@pepys/source-telemetry@0.7.0", "", {}, "sha512-new"],\n  },\n}\n',
    }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['pepys', '0.7.0', '0.6.4', '0.6.4'],
  );

  const changed = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'diff',
    '--name-only',
    'main',
    'release-check/pepys',
  ]);

  expect(status).toBe(0);
  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(changed).toBe(
    'deploy/pepys/bun.lock\ndeploy/pepys/package.json\nimages/pepys/versions.env\nscripts/release/release-pins.json',
  );

  expect(
    stub.calls
      .filter((call) => call.argv.join(' ').startsWith('gh pr create'))
      .map((call) => call.argv.join(' ')),
  ).toStrictEqual([
    'gh pr create --repo zgeoff/cloud --base main --head release-check/pepys --title chore(pepys): bump pepys to 0.7.0 --body-file - --label update:minor,auto-merge',
  ]);
});

test.each([
  ['no digest', null],
  ['a digest of another algorithm', `sha512:${'b'.repeat(64)}`],
])('it leaves the checkout alone when the codex release lists %s', async (_title, digest) => {
  const ctx = await setupTest();

  const dockerfile = `ARG CODEX_VERSION=0.160.1\nARG CODEX_SHA256=${'1'.repeat(64)}\n`;

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/agent/Dockerfile': dockerfile,
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'openai/codex': [
          {
            tag: 'rust-v0.172.0',
            digests: { 'codex-package-x86_64-unknown-linux-musl.tar.gz': digest },
          },
        ],
      },
    }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['codex', '0.172.0', '0.160.1'],
  );

  expect(status).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['the release lists no sha256 digest for codex-package-x86_64-unknown-linux-musl.tar.gz\n'],
  ]);

  expect(stub.calls.filter((call) => call.argv[0] === 'git')).toStrictEqual([]);

  const changes = await checkout.git(['-C', checkout.clone, 'status', '--porcelain']);
  const dockerfileAfter = await Bun.file(join(checkout.clone, 'images/agent/Dockerfile')).text();

  const pinsAfter = await Bun.file(
    join(checkout.clone, 'scripts/release/release-pins.json'),
  ).text();

  expect(changes).toBe('');
  expect(dockerfileAfter).toBe(dockerfile);
  expect(pinsAfter).toBe('{}\n');
});

test('it refuses a dependency it does not know', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner();

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['atc-gateway', '5.0.0', '4.2.0'],
  );

  expect(status).toBe(2);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ["not a release check dependency: 'atc-gateway'\n"],
  ]);

  expect(stub.calls).toStrictEqual([]);
});

test('it refuses a pinned version count that does not match the pins', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner();

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['atc', '5.0.0', '4.2.0'],
  );

  expect(status).toBe(2);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['atc has 3 pins, but 1 pinned versions were given\n'],
  ]);

  expect(stub.calls).toStrictEqual([]);
});

test('it refuses a bump line without a pinned version', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner();

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['atc', '5.0.0'],
  );

  expect(status).toBe(2);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['atc has 3 pins, but 0 pinned versions were given\n'],
  ]);

  expect(stub.calls).toStrictEqual([]);
});

test.skipIf(getReleaseRecord('nixie').freezeReason !== undefined)(
  'it fails without a pull request when the release list misses the pinned release',
  async () => {
    const ctx = await setupTest();

    const stub = buildStubRunner(
      buildStubReleaseGH({
        releases: {
          'zgeoff/nixie': [
            {
              tag: 'v0.7.2',
              notes: '## Migrations\n\nThis release adds no migration since v0.7.1.\n',
            },
            { tag: 'v0.7.1' },
          ],
        },
      }),
    );

    const status = await runReleaseBump(
      { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
      ['nixie', '0.7.2', '0.5.0', '0.5.0', '0.5.0', '0.5.0'],
    );

    expect(status).toBe(1);
    expect(ctx.printOut.mock.calls).toStrictEqual([]);

    expect(ctx.printErr.mock.calls).toStrictEqual([
      [
        'the latest 30 nixie releases do not reach the pinned v0.5.0, so the releases between go unread\n',
      ],
    ]);

    expect(stub.calls.map((call) => call.argv.join(' '))).toStrictEqual([
      'gh release list -R zgeoff/nixie --exclude-drafts --exclude-pre-releases --limit 30 --json tagName',
    ]);
  },
);

test('it leaves the held nixie branch and labels untouched on a stale bump', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner();

  const status = await runReleaseBump(
    { cwd: '/nonexistent/clone', env: {}, run: stub.run, ...ctx },
    ['nixie', '0.7.2', '0.7.0', '0.7.0', '0.7.0', '0.7.0'],
  );

  expect(status).toBe(0);
  expect(stub.calls).toStrictEqual([]);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['Keep nixie v1 pinned for rollback during the v2 transition.\n'],
  ]);
});
