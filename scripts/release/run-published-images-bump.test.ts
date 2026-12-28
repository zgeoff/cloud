import { expect, mock, test } from 'bun:test';
import { buildRealProgramHandler } from '../src/test-utils/build-real-program-handler.ts';
import { buildStubReleaseDocker } from '../src/test-utils/build-stub-release-docker.ts';
import { buildStubReleaseGH } from '../src/test-utils/build-stub-release-gh.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { createCloudCheckout } from '../src/test-utils/create-cloud-checkout.ts';
import { createRestoreJobFiles } from '../src/test-utils/create-restore-job-files.ts';
import { runPublishedImagesBump } from './run-published-images-bump.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { printOut, printErr };
}

test('it opens a gateway minor bump that merges on its own, at the digests the run published', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=7.2.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
    'infra/Pulumi.prod.yaml': `config:\n  geoff-cloud:atcGateway:\n    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}\n`,
  });

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/atc-gateway:7.2.0': `sha256:${'3'.repeat(64)}`,
      'ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1': `sha256:${'2'.repeat(64)}`,
    },
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: {} }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
  );

  const env = {
    ...checkout.env,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'zgeoff/cloud',
    GITHUB_RUN_ID: '4417',
  };

  const status = await runPublishedImagesBump({ cwd: checkout.clone, env, run: stub.run, ...ctx }, [
    'atc-gateway-images',
  ]);

  const diff = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'diff',
    'main',
    'release-check/atc-gateway-images',
    '--',
    'infra/Pulumi.prod.yaml',
  ]);

  const table = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'show',
    'release-check/atc-gateway-images:scripts/release/release-pins.json',
  ]);

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      `pinned atc-gateway-image 7.2.0\natc-gateway-backup-image already pins 3.1.0-r1 sha256:${'2'.repeat(64)}\n`,
    ],
    ['https://github.com/zgeoff/cloud/pull/200\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(diff.split('\n').filter((line) => /^[-+] /u.test(line))).toStrictEqual([
    `-    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}`,
    `+    image: ghcr.io/zgeoff/atc-gateway:7.2.0@sha256:${'3'.repeat(64)}`,
  ]);

  expect(JSON.parse(table)).toStrictEqual({
    'atc-gateway-image': { version: '7.2.0', digest: `sha256:${'3'.repeat(64)}` },
    'atc-gateway-backup-image': { tag: '3.1.0-r1', digest: `sha256:${'2'.repeat(64)}` },
  });

  expect(
    stub.calls
      .filter((call) => call.argv[0] !== 'git')
      .map((call) => [call.argv.join(' '), call.stdin]),
  ).toStrictEqual([
    [
      'docker buildx imagetools inspect ghcr.io/zgeoff/atc-gateway:7.2.0 --format {{json .Manifest}}',
      '',
    ],
    [
      'docker buildx imagetools inspect ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1 --format {{json .Manifest}}',
      '',
    ],
    [
      'gh pr list --repo zgeoff/cloud --head release-check/atc-gateway-images --state open --json number,url,autoMergeRequest,labels,headRefOid,isCrossRepository',
      '',
    ],
    [
      'gh label create update:minor --repo zgeoff/cloud --force --color fbca04 --description a minor release',
      '',
    ],
    [
      'gh label create auto-merge --repo zgeoff/cloud --force --color 0e8a16 --description merges on its own once its checks pass',
      '',
    ],
    [
      'gh pr create --repo zgeoff/cloud --base main --head release-check/atc-gateway-images --title chore(atc-gateway-images): bump atc-gateway-images to 7.2.0+3.1.0-r1 --body-file - --label update:minor,auto-merge',
      `Pins the atc-gateway-images at [7.2.0](https://github.com/zgeoff/atc/releases/tag/%40zgeoff/atc%407.2.0) to the digests [its run](https://github.com/zgeoff/cloud/actions/runs/4417) published. The publish workflow opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| the atc-gateway image (\`infra/Pulumi.prod.yaml\`) | 7.1.0 | 7.2.0 |\n| the atc-gateway backup image (\`infra/Pulumi.prod.yaml\`) | 3.1.0-r1 | unchanged |\n\nIt merges on its own once every check on its head passes.\n\nAfter the merge: The \`release\` job of the \`Main\` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (\`docs/runbooks/prod-apply.md\`). For an atc major release, switch the host after the gateway runs it (\`docs/runbooks/host-switches.md\`).\n`,
    ],
  ]);
});

test('it opens a gateway major bump that waits for review', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=8.0.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
    'infra/Pulumi.prod.yaml': `    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}\n`,
  });

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/atc-gateway:8.0.0': `sha256:${'3'.repeat(64)}`,
      'ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1': `sha256:${'2'.repeat(64)}`,
    },
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: {} }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runPublishedImagesBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc-gateway-images'],
  );

  expect(status).toBe(0);

  expect(stub.calls.map((call) => call.argv.join(' ')).at(-1)).toBe(
    'gh pr create --repo zgeoff/cloud --base main --head release-check/atc-gateway-images --title chore(atc-gateway-images): bump atc-gateway-images to 8.0.0+3.1.0-r1 --body-file - --label update:major,needs-review',
  );

  expect(stub.calls.at(-1)?.stdin).toBe(
    `Pins the atc-gateway-images at [8.0.0](https://github.com/zgeoff/atc/releases/tag/%40zgeoff/atc%408.0.0) to the digests the publish workflow published. The publish workflow opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| the atc-gateway image (\`infra/Pulumi.prod.yaml\`) | 7.1.0 | 8.0.0 |\n| the atc-gateway backup image (\`infra/Pulumi.prod.yaml\`) | 3.1.0-r1 | unchanged |\n\nIt waits for a review, because:\n\n- it is a major release.\n\nAfter the merge: The \`release\` job of the \`Main\` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (\`docs/runbooks/prod-apply.md\`). For an atc major release, switch the host after the gateway runs it (\`docs/runbooks/host-switches.md\`).\n`,
  );
});

test('it opens a backup image bump that waits for review, since no release version moves, with the restore Jobs written beside the pin', async () => {
  const ctx = setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'3'.repeat(64)}
`;

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=7.1.0\nBACKUP_IMAGE_TAG=3.1.0-r2\n',
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
  });

  const expected = await createRestoreJobFiles(
    stack.replace(
      `atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}`,
      `atc-gateway-backup:3.1.0-r2@sha256:${'4'.repeat(64)}`,
    ),
  );

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/atc-gateway:7.1.0': `sha256:${'1'.repeat(64)}`,
      'ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r2': `sha256:${'4'.repeat(64)}`,
    },
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: {} }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
    buildRealProgramHandler(['bun']),
  );

  const status = await runPublishedImagesBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc-gateway-images'],
  );

  const diff = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'diff',
    'main',
    'release-check/atc-gateway-images',
    '--',
    'infra/Pulumi.prod.yaml',
  ]);

  const jobs = await Promise.all(
    ['images/atc-gateway/restore-job.yaml', 'deploy/files/restore-job.yaml'].map((path) =>
      checkout.git([
        `--git-dir=${checkout.origin}`,
        'show',
        `release-check/atc-gateway-images:${path}`,
      ]),
    ),
  );

  expect(status).toBe(0);

  expect(diff.split('\n').filter((line) => /^[-+] /u.test(line))).toStrictEqual([
    `-    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}`,
    `+    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r2@sha256:${'4'.repeat(64)}`,
  ]);

  expect(jobs).toStrictEqual([
    expected['images/atc-gateway/restore-job.yaml'].trimEnd(),
    expected['deploy/files/restore-job.yaml'].trimEnd(),
  ]);

  expect(stub.calls.map((call) => call.argv.join(' ')).at(-1)).toBe(
    'gh pr create --repo zgeoff/cloud --base main --head release-check/atc-gateway-images --title chore(atc-gateway-images): bump atc-gateway-images to 7.1.0+3.1.0-r2 --body-file - --label needs-review',
  );

  expect(stub.calls.at(-1)?.stdin).toBe(
    `Pins the atc-gateway-images at [7.1.0](https://github.com/zgeoff/atc/releases/tag/%40zgeoff/atc%407.1.0) to the digests the publish workflow published. The publish workflow opened this pull request.\n\n| Pin | From | To |\n| --- | --- | --- |\n| the atc-gateway image (\`infra/Pulumi.prod.yaml\`) | 7.1.0 | unchanged |\n| the atc-gateway backup image (\`infra/Pulumi.prod.yaml\`) | 3.1.0-r1 | 3.1.0-r2 |\n\nIt waits for a review, because:\n\n- it moves no release version, so no update type rates the change.\n\nAfter the merge: The \`release\` job of the \`Main\` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (\`docs/runbooks/prod-apply.md\`). For an atc major release, switch the host after the gateway runs it (\`docs/runbooks/host-switches.md\`).\n`,
  );
});

test('it opens a new backup revision after a person closed the one before it', async () => {
  const ctx = setupTest();

  const stack = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}
    publicURL: https://gateway.example.org
    daemons:
      harbour:
        address: 100.64.0.9:8415
        daemonID: 7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
    defaultDaemon: harbour
  geoff-cloud:nixie:
    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'3'.repeat(64)}
`;

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=7.1.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
    'infra/Pulumi.prod.yaml': stack,
    ...(await createRestoreJobFiles(stack)),
  });

  await checkout.git(['-C', checkout.seed, 'switch', '-qc', 'release-check/atc-gateway-images']);

  await Bun.write(
    `${checkout.seed}/infra/Pulumi.prod.yaml`,
    stack.replace(
      `atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}`,
      `atc-gateway-backup:3.1.0-r2@sha256:${'4'.repeat(64)}`,
    ),
  );

  await checkout.git([
    '-C',
    checkout.seed,
    'commit',
    '-qam',
    'chore(atc-gateway-images): bump atc-gateway-images to 7.1.0+3.1.0-r2',
  ]);

  await checkout.git([
    '-C',
    checkout.seed,
    'push',
    '-q',
    'origin',
    'release-check/atc-gateway-images',
  ]);

  await checkout.git(['-C', checkout.seed, 'switch', '-q', 'main']);

  await Bun.write(
    `${checkout.seed}/images/atc-gateway/versions.env`,
    'GATEWAY_IMAGE_TAG=7.1.0\nBACKUP_IMAGE_TAG=3.1.0-r3\n',
  );

  await checkout.git(['-C', checkout.seed, 'commit', '-qam', 'cut backup revision r3']);
  await checkout.git(['-C', checkout.seed, 'push', '-q', 'origin', 'main']);
  await checkout.git(['-C', checkout.clone, 'pull', '-q', 'origin', 'main']);

  const rejected = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'rev-parse',
    'release-check/atc-gateway-images',
  ]);

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/atc-gateway:7.1.0': `sha256:${'1'.repeat(64)}`,
      'ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r3': `sha256:${'5'.repeat(64)}`,
    },
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      closedPRs: [{ headRefOid: rejected, isCrossRepository: false, number: 31 }],
    }),
    docker.answer,
    buildRealProgramHandler(['git'], checkout.env),
    buildRealProgramHandler(['bun']),
  );

  const status = await runPublishedImagesBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc-gateway-images'],
  );

  expect(status).toBe(0);
  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(stub.calls.map((call) => call.argv.join(' ')).at(-1)).toBe(
    'gh pr create --repo zgeoff/cloud --base main --head release-check/atc-gateway-images --title chore(atc-gateway-images): bump atc-gateway-images to 7.1.0+3.1.0-r3 --body-file - --label needs-review',
  );
});

test('it opens no pull request when main already pins the published digests', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': `${JSON.stringify(
      {
        'atc-gateway-image': { version: '7.1.0', digest: `sha256:${'1'.repeat(64)}` },
        'atc-gateway-backup-image': { tag: '3.1.0-r1', digest: `sha256:${'2'.repeat(64)}` },
      },
      null,
      2,
    )}\n`,
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=7.1.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
    'infra/Pulumi.prod.yaml': `    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}\n`,
  });

  const docker = buildStubReleaseDocker({
    manifests: {
      'ghcr.io/zgeoff/atc-gateway:7.1.0': `sha256:${'1'.repeat(64)}`,
      'ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1': `sha256:${'2'.repeat(64)}`,
    },
  });

  const stub = buildStubRunner(docker.answer, buildRealProgramHandler(['git'], checkout.env));

  const status = await runPublishedImagesBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc-gateway-images'],
  );

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      `atc-gateway-image already pins 7.1.0\natc-gateway-backup-image already pins 3.1.0-r1 sha256:${'2'.repeat(64)}\n`,
    ],
  ]);

  expect(stub.calls.filter((call) => call.argv[0] === 'gh')).toStrictEqual([]);
});

test('it fails before any branch when a tag is not on the registry', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=7.2.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
    'infra/Pulumi.prod.yaml': `    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}\n`,
  });

  const docker = buildStubReleaseDocker({ manifests: {} });
  const stub = buildStubRunner(docker.answer, buildRealProgramHandler(['git'], checkout.env));

  const status = await runPublishedImagesBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc-gateway-images'],
  );

  expect(status).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['ERROR: ghcr.io/zgeoff/atc-gateway:7.2.0: not found\n'],
  ]);

  expect(stub.calls.map((call) => call.argv.slice(0, 2).join(' '))).toStrictEqual([
    'git fetch',
    'git show',
    'docker buildx',
  ]);
});

test('it leaves the branch to a newer push when main names other tags than the run published', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'images/atc-gateway/versions.env': 'GATEWAY_IMAGE_TAG=7.2.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
    'infra/Pulumi.prod.yaml': `    image: ghcr.io/zgeoff/atc-gateway:7.1.0@sha256:${'1'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/atc-gateway-backup:3.1.0-r1@sha256:${'2'.repeat(64)}\n`,
  });

  await Bun.write(
    `${checkout.seed}/images/atc-gateway/versions.env`,
    'GATEWAY_IMAGE_TAG=7.3.0\nBACKUP_IMAGE_TAG=3.1.0-r1\n',
  );

  await checkout.git(['-C', checkout.seed, 'commit', '-qam', 'bump the gateway to 7.3.0']);
  await checkout.git(['-C', checkout.seed, 'push', '-q', 'origin', 'main']);

  const docker = buildStubReleaseDocker({ manifests: {} });
  const stub = buildStubRunner(docker.answer, buildRealProgramHandler(['git'], checkout.env));

  const status = await runPublishedImagesBump(
    { cwd: checkout.clone, env: checkout.env, run: stub.run, ...ctx },
    ['atc-gateway-images'],
  );

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      "main names 7.3.0 3.1.0-r1, not the published 7.2.0 3.1.0-r1: the run for main's tags pins them\n",
    ],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(stub.calls.map((call) => call.argv.slice(0, 2).join(' '))).toStrictEqual([
    'git fetch',
    'git show',
  ]);
});

test('it refuses a dependency that is not a published-images record', async () => {
  const ctx = setupTest();
  const stub = buildStubRunner();

  const status = await runPublishedImagesBump(
    { cwd: '/nonexistent', env: {}, run: stub.run, ...ctx },
    ['atc'],
  );

  expect(status).toBe(2);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['usage: run-published-images-bump.ts <atc-gateway-images|cloud-images>\n'],
  ]);
});

test('it opens a pull request that merges on its own for built images, titled by the commit', async () => {
  const ctx = setupTest();
  const sha = 'f'.repeat(40);

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'infra/Pulumi.prod.yaml': [
      `    image: ghcr.io/zgeoff/cloud-files:${'1'.repeat(40)}@sha256:${'1'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-pepys:0.4.6-${'2'.repeat(12)}@sha256:${'2'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-boxxy:${'3'.repeat(40)}@sha256:${'3'.repeat(64)}`,
      '',
    ].join('\n'),
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: {} }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const env = {
    ...checkout.env,
    GITHUB_SHA: sha,
    FILES_IMAGE: `ghcr.io/zgeoff/cloud-files:${sha}@sha256:${'a'.repeat(64)}`,
    PEPYS_IMAGE: `ghcr.io/zgeoff/cloud-pepys:0.4.7-${'f'.repeat(12)}@sha256:${'b'.repeat(64)}`,
    BOXXY_IMAGE: `ghcr.io/zgeoff/cloud-boxxy:${sha}@sha256:${'c'.repeat(64)}`,
  };

  const status = await runPublishedImagesBump({ cwd: checkout.clone, env, run: stub.run, ...ctx }, [
    'cloud-images',
  ]);

  const stack = await checkout.git([
    `--git-dir=${checkout.origin}`,
    'show',
    'release-check/cloud-images:infra/Pulumi.prod.yaml',
  ]);

  const created = stub.calls.find((call) => call.argv.slice(0, 3).join(' ') === 'gh pr create');

  expect(status).toBe(0);
  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(stack.split('\n').map((line) => line.trim())).toStrictEqual([
    `image: ghcr.io/zgeoff/cloud-files:${sha}@sha256:${'a'.repeat(64)}`,
    `image: ghcr.io/zgeoff/cloud-pepys:0.4.7-${'f'.repeat(12)}@sha256:${'b'.repeat(64)}`,
    `image: ghcr.io/zgeoff/cloud-boxxy:${sha}@sha256:${'c'.repeat(64)}`,
  ]);

  expect(created?.argv.join(' ')).toBe(
    `gh pr create --repo zgeoff/cloud --base main --head release-check/cloud-images --title chore(cloud-images): bump cloud-images to ${'f'.repeat(12)} --body-file - --label auto-merge`,
  );

  expect(created?.stdin).toContain(
    `Pins the cloud-images at [${'f'.repeat(12)}](https://github.com/zgeoff/cloud/commit/${sha}) to the digests`,
  );

  expect(created?.stdin).toContain('It merges on its own once every check on its head passes.');
});

test('it moves no built image back when main pins a newer commit than the run', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'packages/files/main.ts': 'one\n',
    'infra/Pulumi.prod.yaml': [
      `    image: ghcr.io/zgeoff/cloud-files:${'1'.repeat(40)}@sha256:${'1'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-pepys:0.4.6-${'2'.repeat(12)}@sha256:${'2'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-boxxy:${'3'.repeat(40)}@sha256:${'3'.repeat(64)}`,
      '',
    ].join('\n'),
  });

  const git = (args: readonly string[]) => checkout.git(['-C', checkout.seed, ...args]);

  await Bun.write(`${checkout.seed}/packages/files/main.ts`, 'two\n');

  await git(['commit', '-qam', 'change the files service']);
  await git(['push', '-q', 'origin', 'main']);

  await checkout.git(['-C', checkout.clone, 'pull', '-q', 'origin', 'main']);

  const older = await git(['rev-parse', 'HEAD']);

  // a newer run's pins merge after the older run's checkout
  await Bun.write(`${checkout.seed}/packages/files/main.ts`, 'three\n');

  await git(['commit', '-qam', 'change the files service again']);

  const newer = await git(['rev-parse', 'HEAD']);

  await Bun.write(
    `${checkout.seed}/infra/Pulumi.prod.yaml`,
    [
      `    image: ghcr.io/zgeoff/cloud-files:${newer}@sha256:${'4'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-pepys:0.4.6-${newer.slice(0, 12)}@sha256:${'5'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-boxxy:${newer}@sha256:${'6'.repeat(64)}`,
      '',
    ].join('\n'),
  );

  await git(['commit', '-qam', 'pin the newer images']);
  await git(['push', '-q', 'origin', 'main']);

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: {} }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const env = {
    ...checkout.env,
    GITHUB_SHA: older,
    FILES_IMAGE: `ghcr.io/zgeoff/cloud-files:${older}@sha256:${'a'.repeat(64)}`,
    PEPYS_IMAGE: `ghcr.io/zgeoff/cloud-pepys:0.4.6-${older.slice(0, 12)}@sha256:${'b'.repeat(64)}`,
    BOXXY_IMAGE: `ghcr.io/zgeoff/cloud-boxxy:${older}@sha256:${'c'.repeat(64)}`,
  };

  const status = await runPublishedImagesBump({ cwd: checkout.clone, env, run: stub.run, ...ctx }, [
    'cloud-images',
  ]);

  expect(status).toBe(0);
  expect(ctx.printErr.mock.calls).toStrictEqual([]);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [`no image of ${older.slice(0, 12)} has new inputs, so no pin moves\n`],
  ]);

  expect(stub.calls.filter((call) => call.argv[0] !== 'git')).toStrictEqual([]);
});

test.each([
  ['@heynixie/pulumi-k8s', 'moves no pin', 'no image of'],
  ['@heynixie/contract', 'moves the files pin', 'pinned files-image'],
  ['@orpc/server', 'moves the files pin', 'pinned files-image'],
])('it reads a bun.lock change to only the %s line, and %s', async (name, _outcome, printed) => {
  const ctx = setupTest();
  const lock = (version: string) => `    "${name}": ["${name}@${version}", "", {}, "sha512-a"],\n`;

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': '{}\n',
    'bun.lock': lock('1.0.0'),
  });

  const git = (args: readonly string[]) => checkout.git(['-C', checkout.seed, ...args]);

  const pinned = await git(['rev-parse', 'HEAD']);

  await Bun.write(
    `${checkout.seed}/infra/Pulumi.prod.yaml`,
    [
      `    image: ghcr.io/zgeoff/cloud-files:${pinned}@sha256:${'1'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-pepys:0.4.6-${pinned.slice(0, 12)}@sha256:${'2'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-boxxy:${pinned}@sha256:${'3'.repeat(64)}`,
      '',
    ].join('\n'),
  );

  await Bun.write(`${checkout.seed}/bun.lock`, lock('1.0.1'));

  await git(['add', '-A']);
  await git(['commit', '-qm', 'bump a package']);
  await git(['push', '-q', 'origin', 'main']);

  await checkout.git(['-C', checkout.clone, 'pull', '-q', 'origin', 'main']);

  const sha = await git(['rev-parse', 'HEAD']);

  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: {} }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const env = {
    ...checkout.env,
    GITHUB_SHA: sha,
    FILES_IMAGE: `ghcr.io/zgeoff/cloud-files:${sha}@sha256:${'a'.repeat(64)}`,
    PEPYS_IMAGE: `ghcr.io/zgeoff/cloud-pepys:0.4.6-${sha.slice(0, 12)}@sha256:${'b'.repeat(64)}`,
    BOXXY_IMAGE: `ghcr.io/zgeoff/cloud-boxxy:${sha}@sha256:${'c'.repeat(64)}`,
  };

  const status = await runPublishedImagesBump({ cwd: checkout.clone, env, run: stub.run, ...ctx }, [
    'cloud-images',
  ]);

  expect(status).toBe(0);
  expect(ctx.printOut.mock.calls[0]?.[0]).toStartWith(printed);
});
