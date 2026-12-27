import { expect, test } from 'bun:test';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { toShellArg } from '../../../to-shell-arg.ts';
import type { StubPullDockerOptions } from '../create-stub-pull-docker.ts';
import { createStubPullDocker, formatStubPullError } from '../create-stub-pull-docker.ts';

// A checkout with the real wrapper and pull script and the files they read. The wrapper runs with
// stand-ins for bun's release download, docker, sleep and the command, so it builds nothing and
// reaches no registry.
async function setupTest() {
  const directory = createTempDir('with-fixture-images-').path;
  const stubDirectory = join(directory, 'bin');
  const repo = join(directory, 'repo');
  const wrapper = join(repo, 'scripts/src/test-utils/shell/with-fixture-images.sh');

  await mkdir(dirname(wrapper), { recursive: true });
  await mkdir(join(repo, 'images/atc-gateway'), { recursive: true });
  await mkdir(join(repo, 'packages/topology'), { recursive: true });
  await copyFile(join(import.meta.dir, 'with-fixture-images.sh'), wrapper);

  await copyFile(
    join(import.meta.dir, '../../../pull-image.sh'),
    join(repo, 'scripts/pull-image.sh'),
  );

  await writeFile(join(repo, 'images/atc-gateway/Dockerfile'), 'FROM scratch\n');
  await writeFile(join(repo, 'packages/topology/constants.json'), '{"atc":{"gatewayPort":4321}}');

  await writeFile(
    join(repo, 'images/atc-gateway/versions.env'),
    'BASE_IMAGE=example/base:1\nRESTIC_IMAGE=example/restic:1\n',
  );

  createStubBin(stubDirectory, 'bun', {
    script: `#!/bin/sh
case "$1" in
  ${toShellArg(join(repo, 'scripts/download-atc-release.ts'))}) mkdir "$2" ;;
  *) echo "unexpected: bun $*" >&2; exit 97 ;;
esac
`,
  });

  createStubBin(stubDirectory, 'sleep');
  createStubBin(stubDirectory, 'tested');

  const toStable = (text: string) =>
    text
      .replaceAll(/fixture-[0-9a-f]{8}/gu, 'fixture-RUN')
      .replaceAll(new RegExp(`${join(directory, 'tmp')}/[^/ ]+`, 'gu'), 'TMP');

  return {
    repo,
    answerPulls: (options: Readonly<StubPullDockerOptions>) =>
      createStubPullDocker(stubDirectory, options),

    // runs the wrapper around `tested`, reading its random run ID as RUN and its folder as TMP
    run: async () => {
      const result = await runBashScript({
        tempDirectory: directory,
        stubDirectory,
        script: wrapper,
        args: ['tested'],
        commands: [
          'bash',
          'cp',
          'dirname',
          'grep',
          'jq',
          'mkdir',
          'mktemp',
          'od',
          'rm',
          'sed',
          'tr',
        ],
        env: {},
      });

      return {
        exitCode: result.exitCode,
        stdout: toStable(result.stdout),
        stderr: result.stderr,
        calls: readStubCalls(stubDirectory).map((call) =>
          toStable([call.name, ...call.argv].join(' ')),
        ),
      };
    },
  };
}

test('it pulls each base again after a pull the registry fails, then builds on it', async () => {
  const ctx = await setupTest();

  ctx.answerPulls({ failedPulls: { 'example/base:1': 1, 'example/restic:1': 1 } });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'built atc-gateway:fixture-RUN and atc-gateway-backup:fixture-RUN\n',
    stderr: '',
    calls: [
      `bun ${join(ctx.repo, 'scripts/download-atc-release.ts')} TMP/context`,
      'docker image inspect --format {{.Id}} example/base:1',
      'docker pull --quiet example/base:1',
      'sleep 10',
      'docker pull --quiet example/base:1',
      'docker image inspect --format {{.Id}} example/restic:1',
      'docker pull --quiet example/restic:1',
      'sleep 10',
      'docker pull --quiet example/restic:1',
      'docker build -q --build-arg BASE_IMAGE=example/base:1 --build-arg GATEWAY_PORT=4321 -t atc-gateway:fixture-RUN TMP/context',
      `docker build -q --build-arg RESTIC_IMAGE=example/restic:1 -t atc-gateway-backup:fixture-RUN ${join(ctx.repo, 'images/atc-gateway/backup')}`,
      'tested',
      'docker rmi -f atc-gateway:fixture-RUN atc-gateway-backup:fixture-RUN cloud/atc-gateway-image cloud/atc-gateway-backup-image',
    ],
  });
});

test('it builds nothing and runs nothing when a base never pulls, and prints the pull log', async () => {
  const ctx = await setupTest();

  ctx.answerPulls({ failedPulls: { 'example/restic:1': 4 } });

  const result = await ctx.run();

  const error = formatStubPullError('example/restic:1');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      'FAIL the images did not build from the pinned, checked binary and pinned bases',
      `    ${error}`,
      '    pull-image.sh: pull 1 of 4 of example/restic:1 failed; trying again in 10s',
      `    ${error}`,
      '    pull-image.sh: pull 2 of 4 of example/restic:1 failed; trying again in 30s',
      `    ${error}`,
      '    pull-image.sh: pull 3 of 4 of example/restic:1 failed; trying again in 60s',
      `    ${error}`,
      '',
    ].join('\n'),
    stderr: '',
    calls: [
      `bun ${join(ctx.repo, 'scripts/download-atc-release.ts')} TMP/context`,
      'docker image inspect --format {{.Id}} example/base:1',
      'docker pull --quiet example/base:1',
      'docker image inspect --format {{.Id}} example/restic:1',
      'docker pull --quiet example/restic:1',
      'sleep 10',
      'docker pull --quiet example/restic:1',
      'sleep 30',
      'docker pull --quiet example/restic:1',
      'sleep 60',
      'docker pull --quiet example/restic:1',
      'docker rmi -f atc-gateway:fixture-RUN atc-gateway-backup:fixture-RUN cloud/atc-gateway-image cloud/atc-gateway-backup-image',
    ],
  });
});
