import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir, writeTreeFiles } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { buildMockSwitchCalls } from './src/test-utils/build-mock-switch-calls.ts';
import { buildMockSystemManifest } from './src/test-utils/build-mock-system-manifest.ts';
import { createStubLoopbackDocker } from './src/test-utils/create-stub-loopback-docker.ts';
import { createStubLoopbackSsh } from './src/test-utils/create-stub-loopback-ssh.ts';
import { createStubNixDocker } from './src/test-utils/create-stub-nix-docker.ts';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';
import { createStubRacingGit } from './src/test-utils/create-stub-racing-git.ts';
import { createSwitchCommit } from './src/test-utils/create-switch-commit.ts';
import { readSwitchCalls } from './src/test-utils/read-switch-calls.ts';

async function setupTest() {
  const temp = createTempDir('switch-geoffcloud-');
  const stubDirectory = join(temp.path, 'bin');
  const origin = join(temp.path, 'origin.git');
  const clone = join(temp.path, 'clone');
  const home = join(temp.path, 'home');
  const buildSaw = join(temp.path, 'build-saw');
  const gitEnv = readGitEnv(home);

  await runGit(temp.path, gitEnv, ['init', '-q', '--bare', '-b', 'main', origin]);
  await runGit(temp.path, gitEnv, ['clone', '-q', origin, clone]);

  // the script's own git calls don't get the test's config, which turns maintenance off
  await runGit(origin, gitEnv, ['config', 'maintenance.auto', 'false']);
  await runGit(clone, gitEnv, ['config', 'maintenance.auto', 'false']);

  // the commit that a test tags as the host's: the same imp pins as the commits the tests add
  await createSwitchCommit(clone, gitEnv, {
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix':
      'image = "ghcr.io/zgeoff/imp-host:3.4.0";\nhostName = "geoffcloud";\n',
  });

  await runGit(clone, gitEnv, ['push', '-q', 'origin', 'main']);
  await mkdir(join(clone, 'scripts', 'host'), { recursive: true });

  // the script and what it runs, untracked, as the check and the build ignore untracked files
  await Promise.all(
    [
      'check-atc-daemon-unit.sh',
      'check-hugetlb-pool.sh',
      'check-imp-pin.sh',
      'check-imp-start.sh',
      'check-impd-artifacts.sh',
      'check-nixie-ready.sh',
      'check-nixie-stopped.sh',
      'check-switch-sources.sh',
      'copy-impd-db.sh',
      'host/activate-system.sh',
      'host/read-system-manifest.sh',
      'nix-image.sh',
      'print-geoffcloud-address.sh',
      'pull-nix-image.sh',
      'stop-ordinary-page-imps.sh',
      'switch-geoffcloud.sh',
      'switch-target.sh',
      'top-up-hugetlb-pool.sh',
      'wait-for-impd.sh',
    ].map((name) => copyFile(join(import.meta.dir, name), join(clone, 'scripts', name))),
  );

  await mkdir(join(clone, 'packages', 'topology'), { recursive: true });

  await writeFile(
    join(clone, 'packages', 'topology', 'constants.json'),
    '{"tailnet":{"nodes":{"geoffcloud":{"address":"100.64.0.7"},"geoffcloudHome":{"address":"100.64.0.8"}}},"atc":{"daemonPort":8415}}\n',
  );

  // a docker and an ssh that answer nothing, until a test names its answers
  createStubNixDocker(stubDirectory, { buildSaw });
  createStubNixosSsh(stubDirectory, { answers: {} });

  // check-nixie-ready.sh counts its tries with seq, and starts at the last one here: its own suite
  // runs all 30, which takes a case past its limit on a busy machine
  await writeFile(join(stubDirectory, 'seq'), '#!/bin/sh\necho "$2"\n', { mode: 0o755 });

  const nixImageSource = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const nixImage = /NIX_IMAGE='(?<image>[^']+)'/u.exec(nixImageSource)?.groups?.['image'] ?? '';

  const calls = buildMockSwitchCalls({
    host: 'root@100.64.0.7',
    home,
    nixImage,
    hostAddress: '100.64.0.7',
  });

  // the runner's resolver, which answers an address with itself; glibc 2.39's getent
  // (nss/getent.c, ahosts_keys_int) prints a row per socket type as printf("%-15s %-6s %s"), the
  // name on the first row only, as `getent ahostsv4 127.0.0.1` printed on 2026-12-24
  createStubBin(stubDirectory, 'getent', {
    answers: [
      {
        args: ['ahostsv4', '100.64.0.7'],
        stdout:
          '100.64.0.7      STREAM 100.64.0.7\n100.64.0.7      DGRAM  \n100.64.0.7      RAW    \n',
      },
      {
        args: ['ahostsv4', '100.64.0.8'],
        stdout:
          '100.64.0.8      STREAM 100.64.0.8\n100.64.0.8      DGRAM  \n100.64.0.8      RAW    \n',
      },
      {
        args: ['ahostsv4', 'other.test'],
        stdout:
          '100.64.0.2      STREAM other.test\n100.64.0.2      DGRAM  \n100.64.0.2      RAW    \n',
      },
    ],
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: 'scripts/switch-geoffcloud.sh',
    args: [],
    cwd: clone,
    commands: [
      'awk',
      'bash',
      'cat',
      'diff',
      'dirname',
      'git',
      'grep',
      'jq',
      'mktemp',
      'paste',
      'rm',
      'sed',
      'sleep',
      'sort',
      'tail',
      'tar',
      'timeout',
      'tr',
    ],
    env: { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    origin,
    clone,
    home,
    buildSaw,
    nixImage,
    calls,
    homeCalls: buildMockSwitchCalls({
      host: 'root@100.64.0.8',
      home,
      nixImage,
      hostAddress: '100.64.0.8',
      target: 'geoffcloud-home',
    }),
    git: async (cwd: string, args: readonly string[]) => {
      const stdout = await runGit(cwd, gitEnv, args);

      return stdout.trim();
    },
    commit: (files: Readonly<Record<string, string>>) => createSwitchCommit(clone, gitEnv, files),
  };
}

test('it checks the deployed stop before and after a switch', async () => {
  const ctx = await setupTest();
  const commit = await ctx.commit({ 'nixos/marker': 'committed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  const stopped = ['ssh', '-o', 'BatchMode=yes', 'root@100.64.0.7', 'bash -s -- k3s'];
  const start = ctx.calls.buildStartImp('agent', 512);

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: ctx.calls.phase.slice(1), stdout: 'nixie.phase=stopped' },
      { args: stopped.slice(1) },
      { args: ctx.calls.images.slice(1), stdout: '{"artifacts":{"bad":[],"badCount":0}}\n' },
      { args: ctx.calls.pool.slice(1), stdout: '0\n' },
      { args: start.slice(1) },
      { args: ctx.calls.activation(commit).slice(1) },
      { args: ctx.calls.readCurrent.slice(1), stdout: `${ctx.calls.built}\n` },
      { args: ctx.calls.listFailedUnits.slice(1) },
      { args: ctx.calls.impdAnswers.slice(1) },
    ],
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  const calls = readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory);

  expect(calls.filter((call) => call.includes('bash -s -- k3s'))).toStrictEqual([stopped, stopped]);
  expect(calls).toContainEqual(start);
  expect(calls).not.toContainEqual(ctx.calls.manifest);
});

test('it checks the applied v2 health and starts the pinned model guest before and after a switch', async () => {
  const ctx = await setupTest();
  const commit = await ctx.commit({ 'nixos/marker': 'committed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  const digest = `0123456789ab${'0'.repeat(52)}`;
  const start = ctx.calls.buildStartImp('nixie-model-guest-0123456789ab', 512);

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: ctx.calls.phase.slice(1), stdout: 'nixie.phase=v2' },
      {
        args: ctx.calls.nixie.slice(1),
        stdout: '{"status":"ready"}',
      },
      {
        args: ctx.calls.manifest.slice(1),
        stdout: JSON.stringify({ model: `oven/bun:1.5.0-slim@sha256:${digest}` }),
      },
      { args: ctx.calls.images.slice(1), stdout: '{"artifacts":{"bad":[],"badCount":0}}\n' },
      { args: ctx.calls.pool.slice(1), stdout: '0\n' },
      { args: start.slice(1) },
      { args: ctx.calls.activation(commit).slice(1) },
      { args: ctx.calls.readCurrent.slice(1), stdout: `${ctx.calls.built}\n` },
      { args: ctx.calls.listFailedUnits.slice(1) },
      { args: ctx.calls.impdAnswers.slice(1) },
    ],
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie v2 ready',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie v2 ready',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  const calls = readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory);

  expect(calls.filter((call) => call.includes(start.at(-1) ?? ''))).toStrictEqual([start, start]);
});

test('it activates the store path its build printed', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/marker': 'committed\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);

  const sawFiles = readdirSync(ctx.buildSaw, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.buildSaw, join(entry.parentPath, entry.name)))
    .toSorted();

  expect(sawFiles).toStrictEqual([
    'nixos/flake.lock',
    'nixos/flake.nix',
    'nixos/hosts/geoffcloud/configuration.nix',
    'nixos/marker',
  ]);

  const sawMarker = await Bun.file(join(ctx.buildSaw, 'nixos', 'marker')).text();

  expect(sawMarker).toBe('committed\n');

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(commit);
});

test('it moves deployed host from an earlier commit to the switched one', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(commit);
});

test("it copies impd's database before it changes the host when the commits move the imp pin", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      copyDatabase: { commit, stdout: 'copy: /root/imp-db-backups/pre\n' },
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier, copy: '/root/imp-db-backups/pre' },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result.exitCode).toBe(0);

  expect(result.stdout).toInclude(
    "== copy impd's database on root@100.64.0.7\ncopy: /root/imp-db-backups/pre\n== switch root@100.64.0.7\n",
  );

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.copyDatabase(commit),
    ctx.calls.activation(commit, earlier, '/root/imp-db-backups/pre'),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);
});

test("it stops with nothing switched, saying how to go on, when impd's database cannot be copied", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      copyDatabase: { commit, stderr: 'no container imp-host\n', exitCode: 1 },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--stop-ordinary-page-imps'] });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 1,
    stderr:
      "no container imp-host\nimpd's database could not be copied, so nothing was switched; fix the cause and switch again, or switch with no copy: IMP_SKIP_DB_COPY=1\n",
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.copyDatabase(commit),
  ]);
});

test('it stops with nothing switched when the copy names no folder that a rollback could use', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      copyDatabase: { commit, stdout: 'copied\n' },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--stop-ordinary-page-imps'] });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 1,
    stderr:
      "impd's database could not be copied, so nothing was switched; fix the cause and switch again, or switch with no copy: IMP_SKIP_DB_COPY=1\n",
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.copyDatabase(commit),
  ]);
});

test('it switches with no database copy when IMP_SKIP_DB_COPY is 1', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, IMP_SKIP_DB_COPY: '1' } });

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toInclude("== made no copy of impd's database (IMP_SKIP_DB_COPY=1)\n");

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);
});

test("it copies impd's database when it cannot read an imp pin", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.lock': 'not json\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      copyDatabase: { commit, stdout: 'copy: /root/imp-db-backups/pre\n' },
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier, copy: '/root/imp-db-backups/pre' },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result.exitCode).toBe(0);

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.copyDatabase(commit),
    ctx.calls.activation(commit, earlier, '/root/imp-db-backups/pre'),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);
});

test('it fails naming the command that moves deployed host when origin refuses the tag', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  // a pre-receive hook that refuses every tag, as a ruleset on tags would
  await writeFile(
    join(ctx.origin, 'hooks', 'pre-receive'),
    '#!/bin/sh\nwhile read -r _ _ ref; do case "$ref" in refs/tags/*) exit 1 ;; esac; done\n',
    { mode: 0o755 },
  );

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      `To ${ctx.origin}`,
      ` ! [remote rejected] ${commit} -> deployed/host (pre-receive hook declined)`,
      `error: failed to push some refs to '${ctx.origin}'`,
      `root@100.64.0.7 runs ${commit.slice(0, 7)}, but deployed/host did not move from ${earlier}; check that no newer switch moved it, then move it with \`git push --force origin ${commit}:refs/tags/deployed/host\``,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test("it sends a remote activation that prints the unit's journal and exits with the unit's status", async () => {
  const ctx = await setupTest();

  // the ssh stand-in answers the activation by its text, so this case runs the remote command itself
  const command = join(ctx.tempDirectory, 'remote-command.sh');
  const remote = join(ctx.tempDirectory, 'remote');

  await writeFile(command, ctx.calls.activation('abc').slice(4).join(''));

  createStubBin(remote, 'date', { answers: [{ args: [], stdout: '1700000000\n' }] });
  createStubBin(remote, 'systemd-run', { answers: [{ args: [], exitCode: 4 }] });

  createStubBin(remote, 'journalctl', {
    answers: [
      { args: ['--sync'] },
      { args: ['-q'], stdout: 'warning: the following units failed: alloy.service\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    script: command,
    stubDirectory: remote,
    commands: ['bash', 'cat'],
    env: {},
    stdin: 'echo activate',
  });

  expect(result).toStrictEqual({
    exitCode: 4,
    stdout: '',
    stderr: ['warning: the following units failed: alloy.service', ''].join('\n'),
  });

  expect(readStubCalls(remote).map((call) => [call.name, call.argv].flat())).toStrictEqual([
    ['date', '+%s'],
    [
      'systemd-run',
      '-E',
      'PATH',
      '-E',
      'LOCALE_ARCHIVE',
      '-E',
      'NIXOS_INSTALL_BOOTLOADER',
      '-E',
      'NIXOS_NO_CHECK',
      '--collect',
      '--no-ask-password',
      '--wait',
      '--quiet',
      '--service-type=exec',
      '--unit=switch-geoffcloud',
      '-p',
      'OnFailure=switch-geoffcloud-alert.service',
      'bash',
      '-c',
      'echo activate',
      'activate-system',
      ctx.calls.built,
      'abc',
      '',
    ],
    ['journalctl', '--sync'],
    [
      'journalctl',
      '-q',
      '-o',
      'cat',
      '--since',
      '@1700000000',
      '_SYSTEMD_UNIT=switch-geoffcloud.service',
    ],
  ]);
});

test("it hands the host's lock the commit deployed host named before the build", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(commit);
});

test("it fails with the host's refusal and how to get past it when the host records another commit", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: {
        commit,
        expected: earlier,
        exitCode: 70,
        stderr: 'refused: the host rejected the switch\n',
      },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 70,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: [
      'refused: the host rejected the switch',
      "the host records another commit for its running system than deployed/host; when the host runs the tag's commit, record it, or move the tag to the commit the host records, then switch again (docs/runbooks/host-switches.md)",
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it leaves a tag that a newer switch moved during the activation, and fails', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  await ctx.git(ctx.clone, [
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'a newer commit that a switch-host run switched',
  ]);

  const newer = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${newer}:refs/heads/newer`]);
  await ctx.git(ctx.clone, ['reset', '-q', '--hard', commit]);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    tagMovedAtActivation: { repository: ctx.origin, commit: newer },
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      `To ${ctx.origin}`,
      ` ! [rejected]        ${commit} -> deployed/host (stale info)`,
      `error: failed to push some refs to '${ctx.origin}'`,
      `root@100.64.0.7 runs ${commit.slice(0, 7)}, but deployed/host did not move from ${earlier}; check that no newer switch moved it, then move it with \`git push --force origin ${commit}:refs/tags/deployed/host\``,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(newer);
});

test('it prints the failed units the host reports after the switch', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: { stdout: 'alloy.service loaded failed failed Alloy\n' },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      'alloy.service loaded failed failed Alloy',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);
});

test('it builds the checked commit when the checkout is edited during the build', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/marker': 'committed\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
    editDuringBuild: join(ctx.clone, 'nixos', 'marker'),
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const checkoutMarker = await Bun.file(join(ctx.clone, 'nixos', 'marker')).text();

  expect(checkoutMarker).toBe('edited\n');

  const sawMarker = await Bun.file(join(ctx.buildSaw, 'nixos', 'marker')).text();

  expect(sawMarker).toBe('committed\n');
});

test('it never builds an untracked file', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/marker': 'committed\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  await writeFile(join(ctx.clone, 'nixos', 'untracked.nix'), '{ }\n');

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const sawFiles = readdirSync(ctx.buildSaw, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.buildSaw, join(entry.parentPath, entry.name)))
    .toSorted();

  expect(sawFiles).toStrictEqual([
    'nixos/flake.lock',
    'nixos/flake.nix',
    'nixos/hosts/geoffcloud/configuration.nix',
    'nixos/marker',
  ]);
});

test('it builds the checked commit when a commit lands after the check', async () => {
  const ctx = await setupTest();

  // the script reads HEAD once, while it checks, and nothing but an interception lands a commit then
  const checked = await ctx.commit({
    'nixos/marker': 'committed\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubRacingGit(ctx.stubDirectory, ctx.clone);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit: checked },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${checked.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${checked}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['git-moved-head'],
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(checked),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const subjects = await ctx.git(ctx.clone, ['log', '--format=%s', '-2']);
  const parent = await ctx.git(ctx.clone, ['rev-parse', 'HEAD~1']);

  expect(subjects).toBe('moved\nchange the host');
  expect(parent).toBe(checked);

  const sawMarker = await Bun.file(join(ctx.buildSaw, 'nixos', 'marker')).text();

  expect(sawMarker).toBe('committed\n');

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(checked);
});

test('it builds and never copies with build only', async () => {
  const ctx = await setupTest();
  const commit = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  const result = await runBashScript({ ...ctx, args: ['--build-only'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [`== build ${commit.slice(0, 7)}`, `built ${ctx.calls.built}`, ''].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it builds with build only when jq is not installed', async () => {
  const ctx = await setupTest();
  const commit = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--build-only'],
    commands: ctx.commands.filter((command) => command !== 'jq'),
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [`== build ${commit.slice(0, 7)}`, `built ${ctx.calls.built}`, ''].join('\n'),
    stderr: '',
  });
});

test('it fails the switch naming the missing artifact, with no rollback when impd reported it before the switch too', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [
        {
          stdout:
            '{"version":"8.21.0","artifacts":{"bad":[{"id":"img-01a2","kind":"image","name":"base","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}\n',
        },
      ],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      "impd's image base has its disk missing",
      "re-add each image from its reference with `impz images add <ref> --name <name>` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)",
      "impd's image base has its disk missing",
      "re-add each image from its reference with `impz images add <ref> --name <name>` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)",
      `the checks after the switch to ${commit.slice(0, 7)} failed; no rollback, the checks failed before the switch too`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it fails the switch naming both counts, with no rollback, when the hugetlb pool was short before the switch too', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '7000\n10240\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '',
    ].join('\n'),
    stderr: [
      'root@100.64.0.7 reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again',
      'root@100.64.0.7 reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again',
      `the checks after the switch to ${commit.slice(0, 7)} failed; no rollback, the checks failed before the switch too`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it stops each imp on 4 kib pages in its stop order before the activation in the pool window', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '10240\n10240\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      listImps: {
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"sleeping"}]\n',
      },
      readImpPages: { stdout: 'imp_1 4K 4K\nimp_2 4K 4K\n' },
      stopImps: ['teapot', 'anvil'],
    },
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--stop-ordinary-page-imps'],
    env: { ...ctx.env, IMP_STOP_ORDER: 'teapot' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 reserved its whole hugetlb pool: 10240 pages',
      '== stop order on root@100.64.0.7: teapot, anvil',
      '== stop teapot: its sleeping guest is on 4 KiB pages',
      '== stop anvil: its sleeping guest is on 4 KiB pages',
      '== stopped 2 imps; each keeps its disk and needs a cold boot at its next use',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 reserved its whole hugetlb pool: 10240 pages',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.listImps,
    ctx.calls.readImpPages,
    ctx.calls.impStop('teapot'),
    ctx.calls.impStop('anvil'),
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(commit);
});

test('it never activates and stops no imp while an image builder runs on 4 kib pages in the pool window', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      listImps: {
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping","kind":"user"},{"id":"imp_2","name":"imp-build-k7m2q9xw","state":"running","kind":"builder"}]\n',
      },
      readImpPages: { stdout: 'imp_1 4K 4K\nimp_2 4K 4K\n' },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--stop-ordinary-page-imps'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'image builder imp-build-k7m2q9xw: its running guest is on 4 KiB pages, and impz stop does not take a builder',
      'wait for each build to end, then run this again',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.listImps,
    ctx.calls.readImpPages,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it stops each imp on 4 kib pages before the activation and fails with a reboot when the pool is short', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '7000\n10240\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      listImps: {
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"}]\n',
      },
      readImpPages: { stdout: 'imp_1 4K 4K\nimp_2 4K 4K\n' },
      stopImps: ['anvil', 'teapot'],
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--stop-ordinary-page-imps'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== stop order on root@100.64.0.7: anvil, teapot',
      '== stop anvil: its running guest is on 4 KiB pages',
      '== stop teapot: its sleeping guest is on 4 KiB pages',
      '== stopped 2 imps; each keeps its disk and needs a cold boot at its next use',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '',
    ].join('\n'),
    stderr: [
      'root@100.64.0.7 reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again',
      'root@100.64.0.7 reserved 7000 of its 10240 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again',
      `the checks after the switch to ${commit.slice(0, 7)} failed; no rollback, the checks failed before the switch too`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.listImps,
    ctx.calls.readImpPages,
    ctx.calls.impStop('anvil'),
    ctx.calls.impStop('teapot'),
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it rolls back to the previous system and fails when nixie is not ready after the switch', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
        {
          stdout:
            '{"status":"degraded","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd refused the client"}}}\n',
          stderr: 'command terminated with exit code 1\n',
          exitCode: 1,
        },
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      rollBack: { commit },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'nixie is not ready after 30 tries: imp_host: impd refused the client',
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      `the checks after the switch to ${commit.slice(0, 7)} failed; rolled back to ${earlier.slice(0, 7)}, which passes the checks`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it rolls back to the previous system and fails when impd starts no imp after the switch', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      startImp: [{}, { stderr: 'impz: the VM did not start\n', exitCode: 1 }, {}],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      rollBack: { commit },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'impz: the VM did not start',
      "impd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind in impz's list",
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      `the checks after the switch to ${commit.slice(0, 7)} failed; rolled back to ${earlier.slice(0, 7)}, which passes the checks`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test("it records the copy it took of impd's database with the activation, for the rollback", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  const copy = '/root/imp-db-backups/pre-1234567-20261224T093000';

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      copyDatabase: {
        commit,
        stdout: `path ${copy}/imp.sqlite\ncopy: ${copy} (4096 bytes, mode 600)\n`,
      },
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
        {
          stdout:
            '{"status":"degraded","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd refused the client"}}}\n',
          stderr: 'command terminated with exit code 1\n',
          exitCode: 1,
        },
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier, copy },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      rollBack: { commit },
    },
  });

  const result = await runBashScript(ctx);

  expect(result.exitCode).toBe(1);

  expect(result.stderr).toEndWith(
    `failed; rolled back to ${earlier.slice(0, 7)}, which passes the checks\n`,
  );

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.copyDatabase(commit),
    ctx.calls.activation(commit, earlier, copy),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);
});

test('it switches the host that the environment names', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@other.test',
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
    },
  });

  const calls = buildMockSwitchCalls({
    host: 'root@other.test',
    home: ctx.home,
    nixImage: ctx.nixImage,
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, GEOFFCLOUD_HOST: 'root@other.test' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@other.test',
      '== check root@other.test before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@other.test configures no hugetlb pool',
      '== switch root@other.test',
      `== root@other.test runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@other.test configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    calls.inspectImage,
    calls.build,
    calls.resolve,
    calls.copy,
    ...calls.checks,
    calls.activation(commit),
    calls.readCurrent,
    calls.listFailedUnits,
    ...calls.settle,
    ...calls.checks,
  ]);
});

test('it rejects an unknown argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['--switch'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: [
      'usage: switch-geoffcloud.sh [--build-only | --stop-ordinary-page-imps | --unattended <revision> <deployed/host commit>]',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds from a branch other than main', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.clone, ['checkout', '-q', '-b', 'topic']);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: ['switch from main, not topic', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it never builds with uncommitted changes', async () => {
  const ctx = await setupTest();

  await ctx.commit({ 'nixos/marker': 'committed\n' });
  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  await writeFile(join(ctx.clone, 'nixos', 'marker'), 'edited\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: ['the checkout has uncommitted changes', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds when git status fails', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.clone, '.git', 'index'), 'x'.repeat(64));

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: '',
    stderr: ['error: bad signature 0x78787878', 'fatal: index file corrupt', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds when the fetch fails', async () => {
  const ctx = await setupTest();

  await rename(ctx.origin, join(ctx.tempDirectory, 'origin-gone.git'));

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: '',
    stderr: [
      `fatal: '${ctx.origin}' does not appear to be a git repository`,
      'fatal: Could not read from remote repository.',
      '',
      'Please make sure you have the correct access rights',
      'and the repository exists.',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds when origin main has moved on', async () => {
  const ctx = await setupTest();

  const other = join(ctx.tempDirectory, 'other');

  await ctx.git(ctx.tempDirectory, ['clone', '-q', ctx.origin, other]);
  await ctx.git(other, ['config', 'maintenance.auto', 'false']);
  await ctx.git(other, ['commit', '-q', '--allow-empty', '-m', 'elsewhere']);
  await ctx.git(other, ['push', '-q', 'origin', 'main']);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: ['main is not origin/main; pull first', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds when deployed host names a commit that main lacks', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.clone, ['commit', '-q', '--allow-empty', '-m', 'newer']);

  const newer = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${newer}:refs/tags/deployed/host`]);
  await ctx.git(ctx.clone, ['reset', '-q', '--hard', 'HEAD~1']);

  const result = await runBashScript(ctx);
  const head = await ctx.git(ctx.clone, ['rev-parse', '--short=7', 'HEAD']);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [
      `deployed/host names ${newer.slice(0, 7)}, which main at ${head} does not hold, so a newer switch may have moved it; pull main and switch again`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(newer);
});

test('it builds with build only when deployed host names a commit that main lacks', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.clone, ['commit', '-q', '--allow-empty', '-m', 'newer']);

  const newer = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${newer}:refs/tags/deployed/host`]);
  await ctx.git(ctx.clone, ['reset', '-q', '--hard', 'HEAD~1']);

  const commit = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  const result = await runBashScript({ ...ctx, args: ['--build-only'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [`== build ${commit.slice(0, 7)}`, `built ${ctx.calls.built}`, ''].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(newer);
});

test('it never builds when deployed host names a commit the clone has never fetched', async () => {
  const ctx = await setupTest();

  const other = join(ctx.tempDirectory, 'other');

  await ctx.git(ctx.tempDirectory, ['clone', '-q', ctx.origin, other]);
  await ctx.git(other, ['config', 'maintenance.auto', 'false']);
  await ctx.git(other, ['commit', '-q', '--allow-empty', '-m', 'newer']);

  const newer = await ctx.git(other, ['rev-parse', 'HEAD']);

  await ctx.git(other, ['push', '-q', 'origin', `${newer}:refs/tags/deployed/host`]);

  const result = await runBashScript(ctx);
  const head = await ctx.git(ctx.clone, ['rev-parse', '--short=7', 'HEAD']);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [
      `deployed/host names ${newer.slice(0, 7)}, which main at ${head} does not hold, so a newer switch may have moved it; pull main and switch again`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds main with an unpushed commit', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.clone, ['commit', '-q', '--allow-empty', '-m', 'unpushed']);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: ['main is not origin/main; pull first', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds when the commit cannot be archived', async () => {
  const ctx = await setupTest();

  await ctx.commit({ 'nixos/marker': 'committed\n' });
  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  const blob = await ctx.git(ctx.clone, ['rev-parse', 'HEAD:nixos/marker']);

  await rm(join(ctx.clone, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: [
      `error: invalid object 100644 ${blob} for 'nixos/marker'`,
      `error: cannot read '${blob}'`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it leaves no snapshot archive behind when the commit cannot be archived', async () => {
  const ctx = await setupTest();

  await ctx.commit({ 'nixos/marker': 'committed\n' });
  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  const blob = await ctx.git(ctx.clone, ['rev-parse', 'HEAD:nixos/marker']);

  await rm(join(ctx.clone, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: [
      `error: invalid object 100644 ${blob} for 'nixos/marker'`,
      `error: cannot read '${blob}'`,
      '',
    ].join('\n'),
  });

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never builds outside a git checkout', async () => {
  const ctx = await setupTest();

  const loose = join(ctx.tempDirectory, 'loose');

  await mkdir(loose);

  await Promise.all(
    ['switch-geoffcloud.sh', 'nix-image.sh', 'switch-target.sh'].map((name) =>
      copyFile(join(ctx.clone, 'scripts', name), join(loose, name)),
    ),
  );

  const result = await runBashScript({
    ...ctx,
    script: 'switch-geoffcloud.sh',
    cwd: loose,
    env: {
      ...ctx.env,
      GEOFFCLOUD_HOST: 'root@100.64.0.7',
      GIT_CEILING_DIRECTORIES: ctx.tempDirectory,
    },
  });

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: '',
    stderr: ['fatal: not a git repository (or any of the parent directories): .git', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it never switches after a failed build', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: {
      exitCode: 1,
      stderr: "error: builder for '/nix/store/x.drv' failed with exit code 1\n",
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [`== build ${commit.slice(0, 7)}`, ''].join('\n'),
    stderr: ["error: builder for '/nix/store/x.drv' failed with exit code 1", ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it never switches when docker cannot reach its daemon', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  // the real docker CLI, with no daemon at its socket
  // the socket sits in its own folder under /tmp, because a path past the 107 bytes of sun_path
  // makes docker 29.7.2 panic or print another error, and a long TMPDIR would pass that
  const sockets = mkdtempSync('/tmp/sw-docker-');

  onTestFinished(() => {
    rmSync(sockets, { recursive: true, force: true });
  });

  createStubLoopbackDocker(ctx.stubDirectory, sockets);

  const socket = join(sockets, 'docker.sock');

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, DOCKER_HOST: `unix://${socket}` },
  });

  const stdout = `== build ${commit.slice(0, 7)}\n`;

  // docker 28 words the error as its daemon client always has, and 29.8.2 as it did on 2026-12-26
  expect(result).toBeOneOf([
    {
      exitCode: 1,
      stdout,
      stderr: `Cannot connect to the Docker daemon at unix://${socket}. Is the docker daemon running?\n`,
    },
    {
      exitCode: 1,
      stdout,
      stderr: `failed to connect to the docker API at unix://${socket}; check if the path is correct and if the daemon is running: dial unix ${socket}: connect: no such file or directory\n`,
    },
  ]);

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it never switches when the build prints no system path', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: 'warning: x\n' },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [`== build ${commit.slice(0, 7)}`, ''].join('\n'),
    stderr: ['the build printed no system path: warning: x', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
  ]);
});

test('it never activates when the copy fails', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  // the copy runs nix inside the pinned Nix image, which no hermetic case can start
  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: { exitCode: 1, stderr: "error: cannot connect to 'root@100.64.0.7'\n" },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: ["error: cannot connect to 'root@100.64.0.7'", ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
  ]);
});

// glibc 2.39's getent exits 2 for a name it cannot find, `getent ahostsv4 999.999.999.999` included
// (checked 2026-12-24), and coreutils' timeout exits 124 when the command outlives it
test.each([
  {
    name: 'a name the resolver cannot find',
    host: 'root@geoffcloud',
    answer: { exitCode: 2 },
    error:
      "the runner's resolver has no IPv4 address for geoffcloud (getent exit 2), so nothing was copied or switched",
  },
  {
    name: 'an out-of-range dotted address',
    host: 'root@999.999.999.999',
    answer: { exitCode: 2 },
    error:
      "the runner's resolver has no IPv4 address for 999.999.999.999 (getent exit 2), so nothing was copied or switched",
  },
  {
    name: 'a lookup that succeeds with no address',
    host: 'root@geoffcloud',
    answer: { exitCode: 0 },
    error:
      "the runner's resolver has no IPv4 address for geoffcloud (getent exit 0), so nothing was copied or switched",
  },
  {
    name: 'a lookup that times out',
    host: 'root@geoffcloud',
    answer: { exitCode: 124 },
    error:
      "the runner's IPv4 lookup of geoffcloud timed out after 30 s, so nothing was copied or switched",
  },
])('it never copies or activates after $name', async (row) => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  const calls = buildMockSwitchCalls({ host: row.host, home: ctx.home, nixImage: ctx.nixImage });

  createStubBin(ctx.stubDirectory, 'getent', {
    answers: [{ args: calls.resolve.slice(1), ...row.answer }],
  });

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, GEOFFCLOUD_HOST: row.host } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      `== copy to ${row.host}`,
      '',
    ].join('\n'),
    stderr: `${row.error}\n`,
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    calls.inspectImage,
    calls.build,
    calls.resolve,
  ]);
});

test('it copies to the first address the runner resolves for the host', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  // the copy fails, so the run ends right after it
  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: { exitCode: 1 },
  });

  const calls = buildMockSwitchCalls({
    host: 'root@geoffcloud',
    home: ctx.home,
    nixImage: ctx.nixImage,
    hostAddress: '100.64.0.2',
  });

  // two addresses, each with getent's three socket-type rows
  createStubBin(ctx.stubDirectory, 'getent', {
    answers: [
      {
        args: ['ahostsv4', 'geoffcloud'],
        stdout: [
          '100.64.0.2      STREAM geoffcloud',
          '100.64.0.2      DGRAM  ',
          '100.64.0.2      RAW    ',
          '100.64.0.3      STREAM ',
          '100.64.0.3      DGRAM  ',
          '100.64.0.3      RAW    ',
          '',
        ].join('\n'),
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, GEOFFCLOUD_HOST: 'root@geoffcloud' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@geoffcloud',
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    calls.inspectImage,
    calls.build,
    calls.resolve,
    calls.copy,
  ]);
});

test('it fails, rolling nothing back, when the host is unreachable', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  // the real ssh, refused by a loopback port where nothing listens
  createStubLoopbackSsh(ctx.stubDirectory);

  // getent answers an IPv4 address with itself, as `getent ahostsv4 127.0.0.1` printed on
  // 2026-12-24 with glibc 2.39
  createStubBin(ctx.stubDirectory, 'getent', {
    answers: [
      {
        args: ['ahostsv4', '127.0.0.1'],
        stdout:
          '127.0.0.1       STREAM 127.0.0.1\n127.0.0.1       DGRAM  \n127.0.0.1       RAW    \n',
      },
    ],
  });

  const calls = buildMockSwitchCalls({
    host: 'ssh://root@127.0.0.1:1',
    home: ctx.home,
    nixImage: ctx.nixImage,
    hostAddress: '127.0.0.1',
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, GEOFFCLOUD_HOST: 'ssh://root@127.0.0.1:1' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to ssh://root@127.0.0.1:1',
      '== check ssh://root@127.0.0.1:1 before the switch',
      '== switch ssh://root@127.0.0.1:1',
      '',
    ].join('\n'),
    stderr: [
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      'cannot read the applied nixie phase',
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      "impd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind in impz's list",
      'ssh: connect to host 127.0.0.1 port 1: Connection refused\r',
      `the activation of ${commit.slice(0, 7)} failed with exit 255; no rollback, the checks failed before the switch too`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    calls.inspectImage,
    calls.build,
    calls.resolve,
    calls.copy,
    calls.phase,
    calls.phase,
    calls.phase,
    calls.images,
    calls.pool,
    calls.buildStartImp('agent', 512),
    calls.activation(commit),
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it rolls back to the previous system and fails when switch to configuration fails', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  // switch-to-configuration-ng's line for failed units, then `systemctl status`, and exit 4,
  // from its main.rs at nixpkgs 4feb8eb8bf30 (checked 2026-10-08), not run for real
  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: {
        commit,
        expected: earlier,
        exitCode: 4,
        stderr:
          'warning: the following units failed: atc-daemon.service\n× atc-daemon.service - atc daemon\n     Active: failed (Result: exit-code)\n',
      },
      rollBack: { commit },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'warning: the following units failed: atc-daemon.service',
      '× atc-daemon.service - atc daemon',
      '     Active: failed (Result: exit-code)',
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      `the activation of ${commit.slice(0, 7)} failed with exit 4; rolled back to ${earlier.slice(0, 7)}, which passes the checks`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test("it exits 75 with no hint and no rollback while another switch holds the host's lock", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: {
        commit,
        expected: earlier,
        exitCode: 75,
        stderr: 'refused: the host rejected the switch\n',
      },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 75,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: ['refused: the host rejected the switch', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it rolls back, and fails naming a rollback that still fails the checks in the step summary', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  const summary = join(ctx.tempDirectory, 'summary');

  await writeFile(summary, '## switch\n');

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
        {
          stdout:
            '{"status":"degraded","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd refused the client"}}}\n',
          stderr: 'command terminated with exit code 1\n',
          exitCode: 1,
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: {
        commit,
        expected: earlier,
        exitCode: 4,
        stderr: 'warning: the following units failed: atc-daemon.service\n',
      },
      rollBack: { commit },
    },
  });

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, GITHUB_STEP_SUMMARY: summary } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'warning: the following units failed: atc-daemon.service',
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      'nixie is not ready after 30 tries: imp_host: impd refused the client',
      `the activation of ${commit.slice(0, 7)} failed with exit 4; rolled back to ${earlier.slice(0, 7)}, which still fails the checks`,
      '',
    ].join('\n'),
  });

  const summaryText = await Bun.file(summary).text();

  expect(summaryText).toBe(
    `## switch\nthe activation of ${commit.slice(0, 7)} failed with exit 4; rolled back to ${earlier.slice(0, 7)}, which still fails the checks\n`,
  );

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it fails naming the exit of a rollback whose own activation fails', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: {
        commit,
        expected: earlier,
        exitCode: 4,
        stderr: 'warning: the following units failed: atc-daemon.service\n',
      },
      rollBack: {
        commit,
        exitCode: 4,
        stderr: 'warning: the following units failed: sshd.service\n',
      },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: [
      'warning: the following units failed: atc-daemon.service',
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      'warning: the following units failed: sshd.service',
      `the activation of ${commit.slice(0, 7)} failed with exit 4; the rollback to ${earlier.slice(0, 7)} failed with exit 4`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.rollback(commit),
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it rolls back and fails when the connection drops as it reads the system the host runs after the switch', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  // only an interception drops an open session here; OpenSSH 10.5p1's line and status for one,
  // checked 2026-10-08
  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: {
        exitCode: 255,
        stderr: 'Connection to 100.64.0.7 closed by remote host.\r\n',
      },
      rollBack: { commit },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'Connection to 100.64.0.7 closed by remote host.\r',
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      `the host's running system could not be read after the switch to ${commit.slice(0, 7)}; rolled back to the previous system, which passes the checks`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const tags = await ctx.git(ctx.origin, ['tag', '--list']);

  expect(tags).toBe('');
});

test('it rolls back to the previous system and fails when the host runs another system after the switch', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: earlier },
      readCurrent: {
        stdout: '/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-nixos-system-geoffcloud-old\n',
      },
      rollBack: { commit },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      `the host runs /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-nixos-system-geoffcloud-old, not the built ${ctx.calls.built}; rolled back to ${earlier.slice(0, 7)}, which passes the checks`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, earlier),
    ctx.calls.readCurrent,
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(earlier);
});

test('it switches and moves the tag when listing the failed units fails', async () => {
  const ctx = await setupTest();

  const commit = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  // systemctl's line and exit 1 from systemd v260.4's systemctl-util.c (checked 2026-10-08)
  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: { exitCode: 1, stderr: 'Failed to list units: Connection timed out\n' },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== deployed/host moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: ['Failed to list units: Connection timed out', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ...ctx.calls.checks,
    ctx.calls.activation(commit),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(commit);
});

test('it activates the revision under the lock with the held commit and leaves the tag to the job', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: recorded },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== root@100.64.0.7 runs ${commit.slice(0, 7)}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  const script = await Bun.file(join(ctx.clone, 'scripts', 'host', 'activate-system.sh')).text();

  const sent = readStubCalls(ctx.stubDirectory)
    .filter((call) => call.argv.join(' ').includes(' activate-system '))
    .map((call) => call.stdin);

  expect(sent).toStrictEqual([script]);

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, recorded),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it holds a new system with another kernel, naming the kernel', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest().replace('6.18', '6.19') },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: [
      'held: the new system changes what decides boot or access (kernel); switch by hand',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it holds a new system whose nftables unit and fstab change, naming each once', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: {
        stdout: buildMockSystemManifest()
          .replace('nftables.service 4444', 'nftables.service 5555')
          .replace('fstab 5555', 'fstab 6666'),
      },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: [
      'held: the new system changes what decides boot or access (file fstab,unit nftables.service); switch by hand',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it holds a new system that no longer starts tailscaled at boot, naming the link', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      readRunningManifest: {
        stdout: `${buildMockSystemManifest()}unit multi-user.target.wants/tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333\n`,
      },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: [
      'held: the new system changes what decides boot or access (unit multi-user.target.wants/tailscaled.service); switch by hand',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it holds when diff cannot compare the manifests', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  // GNU diff exits 2 after "diff: <file>: <strerror>" on a failing read, which no real file gives
  await writeFile(
    join(ctx.stubDirectory, 'diff'),
    '#!/bin/bash\necho "diff: $1: Input/output error" >&2\nexit 2\n',
    { mode: 0o755 },
  );

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  const temp = RegExp.escape(ctx.tempDirectory);

  const snapshot = new RegExp(`${temp}/tmp/tmp\\.[A-Za-z0-9]+`, 'u');

  expect({
    ...result,
    stderr: result.stderr.replace(snapshot, 'SNAPSHOT'),
  }).toStrictEqual({
    exitCode: 3,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '',
    ].join('\n'),
    stderr:
      'held: diff: SNAPSHOT.running: Input/output error\ndiff could not compare the manifests (exit 2)\n',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test("it holds when the system's manifest cannot be read", async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      readRunningManifest: {
        exitCode: 1,
        stderr: "read-system-manifest: no NixOS system at '/run/current-system'\n",
      },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: ["held: read-system-manifest: no NixOS system at '/run/current-system'", ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test("it copies impd's database after the holds when an unattended revision moves the imp pin", async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      copyDatabase: { commit, stdout: 'copy: /root/imp-db-backups/pre\n' },
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: recorded, copy: '/root/imp-db-backups/pre' },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      "== copy impd's database on root@100.64.0.7",
      'copy: /root/imp-db-backups/pre',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== root@100.64.0.7 runs ${commit.slice(0, 7)}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
    ...ctx.calls.checks,
    ctx.calls.copyDatabase(commit),
    ctx.calls.activation(commit, recorded, '/root/imp-db-backups/pre'),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);
});

test('it holds an unattended revision that moves the imp pin, copying nothing, when a check fails before the switch', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"unavailable","parts":{"backup":{"isReady":false,"reason":"the last backup is late"}}}\n',
          exitCode: 1,
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 3,
    stderr: [
      'nixie is not ready after 30 tries: backup: the last backup is late',
      'held: the switch moves imp, and the checks failed before it, so a failed switch would not roll back; the next push tries again',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
    ...ctx.calls.checks,
  ]);
});

test("it fails with the host's status, and rolls nothing back, when the host refuses the activation", async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: {
        commit,
        expected: recorded,
        exitCode: 70,
        stderr: 'refused: the host rejected the switch\n',
      },
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 70,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      '',
    ].join('\n'),
    stderr: ['refused: the host rejected the switch', ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, recorded),
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it rolls back to the running system and fails, leaving the tag, when nixie is not ready after the switch', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  const summary = join(ctx.tempDirectory, 'summary');

  await writeFile(summary, '## switch-host\n');

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
        {
          stdout:
            '{"status":"degraded","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd refused the client"}}}\n',
          stderr: 'command terminated with exit code 1\n',
          exitCode: 1,
        },
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: recorded },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      rollBack: { commit },
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--unattended', commit, recorded],
    env: { ...ctx.env, GITHUB_STEP_SUMMARY: summary },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '',
    ].join('\n'),
    stderr: [
      'nixie is not ready after 30 tries: imp_host: impd refused the client',
      `== roll back root@100.64.0.7 from ${commit.slice(0, 7)}`,
      `the checks after the switch to ${commit.slice(0, 7)} failed; rolled back to ${recorded.slice(0, 7)}, which passes the checks`,
      '',
    ].join('\n'),
  });

  const summaryText = await Bun.file(summary).text();

  expect(summaryText).toBe(
    `## switch-host\nthe checks after the switch to ${commit.slice(0, 7)} failed; rolled back to ${recorded.slice(0, 7)}, which passes the checks\n`,
  );

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, recorded),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
    ctx.calls.rollback(commit),
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test("it holds when the host's commit is no ancestor of the revision", async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);
  await ctx.git(ctx.clone, ['checkout', '-q', '-b', 'elsewhere', recorded]);
  await ctx.git(ctx.clone, ['commit', '-q', '--allow-empty', '-m', 'a commit off the revision']);

  const off = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['checkout', '-q', 'main']);

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, off] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr: [
      `held: deployed/host at ${off} is not an ancestor of ${commit}, so the switch cannot say what the host runs`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it fails when the revision is not on origin main', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);
  await ctx.commit({ 'nixos/marker': 'changed\n' });
  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);
  await ctx.git(ctx.clone, ['commit', '-q', '--allow-empty', '-m', 'unpushed']);

  const unpushed = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);
  const result = await runBashScript({ ...ctx, args: ['--unattended', unpushed, recorded] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [`${unpushed} is not on main`, ''].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);

  const deployedHost = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(deployedHost).toBe(recorded);
});

test('it builds the revision it is given while the checkout stays on another branch with edits', async () => {
  const ctx = await setupTest();

  // the host runs the first commit, and the revision changes a file no check reads
  const recorded = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:3.4.0";\n',
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main', `${recorded}:refs/tags/deployed/host`]);

  const commit = await ctx.commit({ 'nixos/marker': 'changed\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);
  await ctx.git(ctx.clone, ['checkout', '-q', '-b', 'topic', recorded]);

  await mkdir(join(ctx.clone, 'nixos'), { recursive: true });
  await writeFile(join(ctx.clone, 'nixos', 'marker'), 'edited\n');

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.calls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    answers: {
      nixie: [
        {
          stdout:
            '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true}}}\n',
        },
      ],
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '0\n' }],
      activate: { commit, expected: recorded },
      readCurrent: { stdout: `${ctx.calls.built}\n` },
      listFailedUnits: {},
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
    },
  });

  const result = await runBashScript({ ...ctx, args: ['--unattended', commit, recorded] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.calls.built}`,
      '== copy to root@100.64.0.7',
      '== check root@100.64.0.7 before the switch',
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      '== switch root@100.64.0.7',
      `== root@100.64.0.7 runs ${ctx.calls.built}`,
      '== nixie ready: store, imp_host',
      '== impd reports no bad artifact',
      '== root@100.64.0.7 configures no hugetlb pool',
      `== root@100.64.0.7 runs ${commit.slice(0, 7)}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.inspectImage,
    ctx.calls.build,
    ctx.calls.resolve,
    ctx.calls.copy,
    ctx.calls.readRunningManifest,
    ctx.calls.readNewManifest,
    ...ctx.calls.checks,
    ctx.calls.activation(commit, recorded),
    ctx.calls.readCurrent,
    ctx.calls.listFailedUnits,
    ...ctx.calls.settle,
    ...ctx.calls.checks,
  ]);

  const sawMarker = await Bun.file(join(ctx.buildSaw, 'nixos', 'marker')).text();

  expect(sawMarker).toBe('changed\n');
});

test('it fails with a usage error when it gets no revision or no held commit', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['--unattended', 'abc'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: [
      'usage: switch-geoffcloud.sh [--build-only | --stop-ordinary-page-imps | --unattended <revision> <deployed/host commit>]',
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it switches the home server with its own build, checks and tag', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/home`]);

  const commit = await ctx.commit({ 'nixos/marker': 'home\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.homeCalls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.64.0.8',
    target: 'geoffcloud-home',
    answers: {
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '18432\n18432\n' }],
      atcDaemon: [{ stdout: 'active\n1\n' }],
      impdAnswers: [{}],
      activate: { commit, expected: earlier },
      readCurrent: { stdout: `${ctx.homeCalls.built}\n` },
      listFailedUnits: {},
    },
  });

  // a GEOFFCLOUD_HOST in the operator's shell must not send the home server's system to geoffcloud
  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home', GEOFFCLOUD_HOST: 'root@100.64.0.7' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `== build ${commit.slice(0, 7)}`,
      `built ${ctx.homeCalls.built}`,
      '== copy to root@100.64.0.8',
      '== check root@100.64.0.8 before the switch',
      '== impd reports no bad artifact',
      '== root@100.64.0.8 reserved its whole hugetlb pool: 18432 pages',
      '== atc-daemon is active and listens',
      '== switch root@100.64.0.8',
      `== root@100.64.0.8 runs ${ctx.homeCalls.built}`,
      '== impd reports no bad artifact',
      '== root@100.64.0.8 reserved its whole hugetlb pool: 18432 pages',
      '== atc-daemon is active and listens',
      `== deployed/home moved to ${commit}`,
      '',
    ].join('\n'),
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.homeCalls.inspectImage,
    ctx.homeCalls.build,
    ctx.homeCalls.resolve,
    ctx.homeCalls.copy,
    ...ctx.homeCalls.mounts,
    ...ctx.homeCalls.checks,
    ctx.homeCalls.activation(commit, earlier),
    ctx.homeCalls.readCurrent,
    ctx.homeCalls.listFailedUnits,
    ...ctx.homeCalls.settle,
    ...ctx.homeCalls.checks,
  ]);

  const tags = await ctx.git(ctx.origin, ['tag', '--list', 'deployed/*']);
  const deployedHome = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/home']);

  expect({ tags, deployedHome }).toStrictEqual({ tags: 'deployed/home', deployedHome: commit });
});

test("it reserves the rest of the home server's short pool after the activation", async () => {
  const ctx = await setupTest();
  const commit = await ctx.commit({ 'nixos/marker': 'home\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.homeCalls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.64.0.8',
    target: 'geoffcloud-home',
    answers: {
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [
        { stdout: '18432\n18432\n' },
        { stdout: '18222\n18432\n' },
        { stdout: '18432\n18432\n' },
      ],
      topUpPool: { pages: 18_432 },
      atcDaemon: [{ stdout: 'active\n1\n' }],
      impdAnswers: [{}],
      activate: { commit },
      readCurrent: { stdout: `${ctx.homeCalls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory).slice(-7)).toStrictEqual([
    ctx.homeCalls.impdAnswers,
    ctx.homeCalls.pool,
    ctx.homeCalls.topUpPool(18_432),
    ...ctx.homeCalls.checks,
  ]);
});

test("it copies the home server's database before a switch that moves the imp pin", async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/home`]);

  const commit = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.homeCalls.built}\n` },
    copy: {},
  });

  const copy = `/root/imp-db-backups/pre-${commit.slice(0, 7)}-20261008T120000`;

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.64.0.8',
    target: 'geoffcloud-home',
    answers: {
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '18432\n18432\n' }],
      atcDaemon: [{ stdout: 'active\n1\n' }],
      impdAnswers: [{}],
      copyDatabase: { commit, stdout: `copy: ${copy} (73728 bytes, mode 600)\n` },
      activate: { commit, expected: earlier, copy },
      readCurrent: { stdout: `${ctx.homeCalls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory).slice(6, 12)).toStrictEqual([
    ...ctx.homeCalls.checks,
    ctx.homeCalls.copyDatabase(commit),
    ctx.homeCalls.activation(commit, earlier, copy),
  ]);
});

test('it rolls the home server back when its atc daemon is down after the switch', async () => {
  const ctx = await setupTest();
  const earlier = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${earlier}:refs/tags/deployed/home`]);

  const commit = await ctx.commit({ 'nixos/marker': 'home\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.homeCalls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.64.0.8',
    target: 'geoffcloud-home',
    answers: {
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '18432\n18432\n' }],
      atcDaemon: [{ stdout: 'active\n1\n' }, { stdout: 'failed\n0\n' }, { stdout: 'active\n1\n' }],
      impdAnswers: [{}],
      activate: { commit, expected: earlier },
      rollBack: { commit },
      readCurrent: { stdout: `${ctx.homeCalls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 1,
    stderr: [
      "atc-daemon.service on root@100.64.0.8 is 'failed', not active",
      `== roll back root@100.64.0.8 from ${commit.slice(0, 7)}`,
      `the checks after the switch to ${commit.slice(0, 7)} failed; rolled back to ${earlier.slice(0, 7)}, which passes the checks`,
      '',
    ].join('\n'),
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory).slice(-7)).toStrictEqual([
    ctx.homeCalls.rollback(commit),
    ...ctx.homeCalls.settle,
    ...ctx.homeCalls.checks,
  ]);

  const deployedHome = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/home']);

  expect(deployedHome).toBe(earlier);
});

// The command the switch sends for a rollback, run against the real activate-system.sh, under a
// systemd-run that gives the unit only the variables it is named, as systemd does
test("it gives the home server's rollback restore impd's dataset on the pool fast", async () => {
  const ctx = await setupTest();

  const host = join(ctx.tempDirectory, 'host');
  const failed = join(host, 'failed-system');
  const previous = join(host, 'previous-system');
  const restoreSaw = join(host, 'restore-saw');
  const hostBin = join(host, 'bin');

  await writeTreeFiles(host, {
    'state/switches': `abc1234 ${failed}\n`,
    'state/previous': `def5678 ${previous}\n`,
    'state/impd-copy': '/root/imp-db-backups/pre-abc1234-20261008T120000\n',
  });

  await mkdir(join(failed, 'sw', 'bin'), { recursive: true });
  await mkdir(join(previous, 'bin'), { recursive: true });
  await mkdir(hostBin, { recursive: true });

  await writeFile(
    join(failed, 'sw', 'bin', 'restore-impd-db'),
    `#!/bin/sh\necho "$IMPD_DATASET $*" > '${restoreSaw}'\n`,
    { mode: 0o755 },
  );

  await writeFile(join(previous, 'bin', 'switch-to-configuration'), '#!/bin/sh\n', { mode: 0o755 });

  await writeFile(
    join(hostBin, 'systemd-run'),
    [
      '#!/bin/bash',
      'passed=()',
      'while [ "$1" != bash ]; do',
      '  if [ "$1" = -E ]; then shift; if [ -v "$1" ]; then declare -n ref="$1"; passed+=("$1=$ref"); fi; fi',
      '  shift',
      'done',
      `exec /usr/bin/env -i "\${passed[@]}" STATE_DIR='${host}/state' LOCK_FILE='${host}/lock' PROFILE='${host}/profile' "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  await Promise.all(
    ['nix-env', 'journalctl'].map((name) =>
      writeFile(join(hostBin, name), '#!/bin/sh\n', { mode: 0o755 }),
    ),
  );

  const sent = ctx.homeCalls.rollback('abc1234').at(-1) ?? '';
  const command = join(host, 'command.sh');

  await writeFile(
    command,
    `export PATH='${hostBin}':"$PATH"\n${sent.replace(ctx.homeCalls.built, failed)}\n`,
  );

  const activate = await Bun.file(join(import.meta.dir, 'host', 'activate-system.sh')).text();

  const result = await runBashScript({
    tempDirectory: ctx.tempDirectory,
    stubDirectory: ctx.stubDirectory,
    script: command,
    args: [],
    commands: ['bash', 'cat', 'date', 'dirname', 'flock', 'mkdir', 'rm', 'tail'],
    env: {},
    stdin: activate,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  const saw = await Bun.file(restoreSaw).text();

  expect(saw).toBe(
    `fast/imp --roll-back /root/imp-db-backups/pre-abc1234-20261008T120000 ${previous}\n`,
  );
});

test('it refuses an unknown target before anything runs', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-laptop' },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      "switch-target: SWITCH_TARGET must be geoffcloud or geoffcloud-home, not 'geoffcloud-laptop'\n",
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test('it switches the home server unattended, and leaves its tag to the job', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(ctx.clone, ['rev-parse', 'HEAD']);

  await ctx.git(ctx.clone, ['push', '-q', 'origin', `${recorded}:refs/tags/deployed/home`]);

  const commit = await ctx.commit({ 'nixos/marker': 'home\n' });

  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.homeCalls.built}\n` },
    copy: {},
  });

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.64.0.8',
    target: 'geoffcloud-home',
    answers: {
      images: [{ stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
      pool: [{ stdout: '18432\n18432\n' }],
      atcDaemon: [{ stdout: 'active\n1\n' }],
      impdAnswers: [{}],
      readRunningManifest: { stdout: buildMockSystemManifest() },
      readNewManifest: { stdout: buildMockSystemManifest() },
      activate: { commit, expected: recorded },
      readCurrent: { stdout: `${ctx.homeCalls.built}\n` },
      listFailedUnits: {},
    },
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--unattended', commit, recorded],
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  const deployedHome = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/home']);

  expect(deployedHome).toBe(recorded);
});

test('it switches nothing on the home server when a boot partition is not mounted', async () => {
  const ctx = await setupTest();

  await ctx.commit({ 'nixos/marker': 'home\n' });
  await ctx.git(ctx.clone, ['push', '-q', 'origin', 'main']);

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: `${ctx.homeCalls.built}\n` },
    copy: {},
  });

  // mountpoint exits non-zero for a folder that is no mount
  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.64.0.8',
    target: 'geoffcloud-home',
    answers: { mounts: [{}, { exitCode: 32 }] },
  });

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 1,
    stderr:
      '/boot-fallback is not mounted on root@100.64.0.8, or could not be checked, so nothing switched; mount it, then switch again (docs/runbooks/home-server.md)\n',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory).slice(-2)).toStrictEqual(
    ctx.homeCalls.mounts,
  );
});
