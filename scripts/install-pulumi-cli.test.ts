import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { runBashScript } from './src/test-utils/run-bash-script.ts';
import { toShellArg } from './to-shell-arg.ts';

// The curl stand-in answers a missing file as curl 8.5.0 did for an HTTP 404 with -f, checked
// against the npm registry on 2026-10-13. Which status get.pulumi.com sends is not checked.
async function setupTest() {
  const temp = createTempDir('install-pulumi-cli-');
  const repo = join(temp.path, 'repo');
  const release = join(temp.path, 'release');
  const served = join(temp.path, 'pulumi');
  const runnerTemp = join(temp.path, 'runner-temp');
  const githubPath = join(temp.path, 'github-path');
  const stubDirectory = join(temp.path, 'bin');

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await mkdir(join(repo, 'infra'));
  await mkdir(join(release, 'pulumi'), { recursive: true });
  await mkdir(served);
  await mkdir(runnerTemp);

  await copyFile(
    join(import.meta.dir, 'install-pulumi-cli.sh'),
    join(repo, 'scripts', 'install-pulumi-cli.sh'),
  );

  createStubBin(stubDirectory, 'curl', {
    script: [
      '#!/bin/sh',
      'base=https://get.pulumi.com/releases/sdk/',
      'file="$(basename "$2")"',
      'if [ "$#" != 2 ] || [ "$base$file" != "$2" ] || { [ "$1" != -fsSLO ] && [ "$1" != -fsSL ]; }; then',
      '  echo "unexpected: $*" >&2',
      '  exit 97',
      'fi',
      `served=${toShellArg(served)}`,
      'if [ ! -f "$served/$file" ]; then',
      '  echo "curl: (22) The requested URL returned error: 404" >&2',
      '  exit 22',
      'fi',
      'if [ "$1" = -fsSLO ]; then exec cp "$served/$file" "./$file"; fi',
      'exec cat "$served/$file"',
      '',
    ].join('\n'),
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: 'scripts/install-pulumi-cli.sh',
    args: [],
    cwd: repo,
    commands: ['basename', 'cat', 'cp', 'dirname', 'grep', 'gzip', 'jq', 'sha256sum', 'tar'],
    env: { RUNNER_TEMP: runnerTemp, GITHUB_PATH: githubPath },
    infra: join(repo, 'infra', 'package.json'),
    release,
    served,
    cli: join(release, 'pulumi', 'pulumi'),
    tarball: join(served, 'pulumi-v1.2.3-linux-x64.tar.gz'),
    checksums: join(served, 'pulumi-1.2.3-checksums.txt'),
    runnerTemp,
    githubPath,
  };
}

test('it installs the pinned release and adds it to the path', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.infra,
    '{"dependencies":{"@pulumi/pulumi":"1.2.3","@pulumi/kubernetes":"4.5.6"}}\n',
  );

  await writeFile(ctx.cli, '#!/bin/sh\necho "pulumi $*"\n');
  await chmod(ctx.cli, 0o755);
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  const archive = await Bun.file(ctx.tarball).bytes();

  const sum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');

  await writeFile(
    ctx.checksums,
    `${sum}  pulumi-v1.2.3-linux-x64.tar.gz\n${sum}  pulumi-v1.2.3-darwin-arm64.tar.gz\n`,
  );

  await writeFile(ctx.githubPath, '/earlier/bin\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: OK\npulumi plugin install resource kubernetes 4.5.6\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['curl', '-fsSLO', 'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz'],
    ['curl', '-fsSL', 'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt'],
  ]);

  const installed = await Bun.file(join(ctx.runnerTemp, 'pulumi', 'pulumi')).bytes();
  const built = await Bun.file(ctx.cli).bytes();

  expect(installed).toStrictEqual(built);

  const githubPathsText = await Bun.file(ctx.githubPath).text();

  expect(githubPathsText).toBe(`/earlier/bin\n${ctx.runnerTemp}/pulumi\n`);
});

test('it installs no plugin when infra pins no kubernetes provider', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.cli, '#!/bin/sh\necho "pulumi $*"\n');
  await chmod(ctx.cli, 0o755);
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  const archive = await Bun.file(ctx.tarball).bytes();

  const sum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');

  await writeFile(ctx.checksums, `${sum}  pulumi-v1.2.3-linux-x64.tar.gz\n`);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: OK\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['curl', '-fsSLO', 'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz'],
    ['curl', '-fsSL', 'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt'],
  ]);
});

test('it refuses a tarball whose checksum does not match', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.cli, '#!/bin/sh\necho pulumi\n');
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  await writeFile(
    ctx.checksums,
    '1111111111111111111111111111111111111111111111111111111111111111  pulumi-v1.2.3-linux-x64.tar.gz\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'pulumi-v1.2.3-linux-x64.tar.gz: FAILED\n',
    stderr: 'sha256sum: WARNING: 1 computed checksum did NOT match\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['curl', '-fsSLO', 'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz'],
    ['curl', '-fsSL', 'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt'],
  ]);

  expect(existsSync(join(ctx.runnerTemp, 'pulumi'))).toBeFalse();
  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it fails when the checksum file lacks the tarball', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"1.2.3"}}\n');
  await writeFile(ctx.cli, '#!/bin/sh\necho pulumi\n');
  await $`tar -C ${ctx.release} -czf ${ctx.tarball} pulumi`;

  await writeFile(
    ctx.checksums,
    '1111111111111111111111111111111111111111111111111111111111111111  pulumi-v1.2.3-darwin-arm64.tar.gz\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "sha256sum: 'standard input': no properly formatted checksum lines found\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['curl', '-fsSLO', 'https://get.pulumi.com/releases/sdk/pulumi-v1.2.3-linux-x64.tar.gz'],
    ['curl', '-fsSL', 'https://get.pulumi.com/releases/sdk/pulumi-1.2.3-checksums.txt'],
  ]);

  expect(existsSync(join(ctx.runnerTemp, 'pulumi'))).toBeFalse();
  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it fails with curls error when the release is missing', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"9.9.9"}}\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 22,
    stdout: '',
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['curl', '-fsSLO', 'https://get.pulumi.com/releases/sdk/pulumi-v9.9.9-linux-x64.tar.gz'],
  ]);

  expect(existsSync(ctx.githubPath)).toBeFalse();
});

test('it requires the runner temp directory', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, env: { GITHUB_PATH: ctx.githubPath } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'scripts/install-pulumi-cli.sh: line 13: RUNNER_TEMP: set RUNNER_TEMP to the directory the CLI goes in\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it requires the github path file', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, env: { RUNNER_TEMP: ctx.runnerTemp } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'scripts/install-pulumi-cli.sh: line 14: GITHUB_PATH: set GITHUB_PATH to the file that takes the paths for later steps\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
