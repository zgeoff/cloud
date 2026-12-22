import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubChecksDocker } from './src/test-utils/create-stub-checks-docker.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';
import { writeFileModesScript } from './src/test-utils/write-file-modes-script.ts';

// The repository the git stand-in stands for starts empty, with nothing for ls-files to list. No
// test depends on the machine's /dev/kvm: each names its own device, or one that is missing.
async function setupTest() {
  const temp = createTempDir('run-nixos-checks-');
  const repo = join(temp.path, 'repo');
  const stubDirectory = join(temp.path, 'bin');

  await mkdir(repo);

  const listFiles = [
    '-C',
    repo,
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--deduplicate',
  ];

  createStubBin(stubDirectory, 'git', {
    answers: [{ args: ['rev-parse', '--show-toplevel'], stdout: `${repo}\n` }, { args: listFiles }],
  });

  const pin = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const image = pin.split("NIX_IMAGE='")[1]?.split("'")[0] ?? '';

  // the parts of a nix container's argv
  const store = ['-v', 'cloud-nixos-checks-store:/nix'];
  const nix = [image, 'nix', '--extra-experimental-features', 'nix-command flakes'];

  const buildOptions = [
    '--option',
    'system-features',
    'kvm nixos-test benchmark big-parallel uid-range',
    '--max-jobs',
    '2',
    'build',
    '--no-link',
    '-L',
  ];

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'run-nixos-checks.sh'),
    args: [],
    commands: ['cat', 'cp', 'dirname', 'grep', 'jq', 'mktemp', 'rm', 'sed', 'sort', 'tar'],
    repo,
    kvm: join(temp.path, 'kvm'),
    noKvm: join(temp.path, 'no-kvm'),
    cache: join(temp.path, 'cache'),
    sourceCopy: join(temp.path, 'source-copy'),

    // the script's own temp folder and files, whose names change on each run
    tempFolder: new RegExp(`${join(temp.path, 'tmp', 'tmp')}\\.[A-Za-z0-9]+`, 'u'),
    git: [['git', 'rev-parse', '--show-toplevel'], ['git', listFiles].flat()],
    listFiles,
    docker: ['docker', 'run', '--rm', '--network', 'host'],
    limits: ['--cpuset-cpus', '0-1', '--memory', '7g', '--memory-swap', '7g'],
    store,
    nix,
    source: [store, '-v', 'TMP:/src:ro', '-w', '/src', nix].flat(),
    eval: [
      'eval',
      '--raw',
      'path:/src?dir=nixos#checks.x86_64-linux',
      '--apply',
      String.raw`checks: builtins.concatStringsSep "\n" (builtins.attrNames checks) + "\n"`,
    ],
    pathInfo: ['path-info', '--derivation'],
    buildOptions,
    build: [nix, buildOptions].flat(),
  };
}

test('it builds every check the flake declares from a snapshot of the tracked and unignored files', async () => {
  const ctx = await setupTest();

  // a tracked file, an untracked one git lists, and an ignored one it does not; ls-files also
  // names nixos/gone.nix, deleted from the working tree
  await mkdir(join(ctx.repo, 'nixos'));
  await mkdir(join(ctx.repo, 'scripts'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), 'tracked\n');
  await writeFile(join(ctx.repo, 'scripts', 'untracked.sh'), 'untracked\n');
  await writeFile(join(ctx.repo, 'notes.txt'), 'ignored\n');
  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o600);

  createStubBin(ctx.stubDirectory, 'git', {
    answers: [
      { args: ['rev-parse', '--show-toplevel'], stdout: `${ctx.repo}\n` },
      {
        args: ctx.listFiles,
        stdout: 'nixos/flake.nix\0nixos/gone.nix\0scripts/untracked.sh\0',
      },
    ],
  });

  createStubChecksDocker(ctx.stubDirectory, {
    checks: 'atc-daemon\nimpd-restore\nimpd-restore-boundaries\n',
    sourceCopy: ctx.sourceCopy,
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { KVM_DEVICE: ctx.kvm },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [ctx.docker, ctx.source, ctx.eval].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.impd-restore',
    ].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.impd-restore-boundaries',
    ].flat(),
    [
      ctx.docker,
      '--device',
      `${ctx.kvm}:/dev/kvm`,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
      '/nix/store/00000000000000000000000000000000-impd-restore.drv^*',
      '/nix/store/00000000000000000000000000000000-impd-restore-boundaries.drv^*',
    ].flat(),
  ]);

  // the deleted nixos/gone.nix and the untracked, ignored notes.txt stay out
  const copied = readdirSync(ctx.sourceCopy, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.sourceCopy, join(entry.parentPath, entry.name)));

  expect(copied.toSorted()).toStrictEqual(['nixos/flake.nix', 'scripts/untracked.sh']);

  const flakeText = await Bun.file(join(ctx.sourceCopy, 'nixos', 'flake.nix')).text();

  expect(flakeText).toBe('tracked\n');
  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it caps every nix container at the cpus and memory the environment names', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o600);

  createStubChecksDocker(ctx.stubDirectory, { checks: 'atc-daemon\nimpd-restore\n' });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { KVM_DEVICE: ctx.kvm, NIXOS_CHECKS_CPUS: '0-1', NIXOS_CHECKS_MEMORY: '7g' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [ctx.docker, ctx.limits, ctx.source, ctx.eval].flat(),
    [
      ctx.docker,
      ctx.limits,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.limits,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.impd-restore',
    ].flat(),
    [
      ctx.docker,
      ctx.limits,
      '--device',
      `${ctx.kvm}:/dev/kvm`,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
      '/nix/store/00000000000000000000000000000000-impd-restore.drv^*',
    ].flat(),
  ]);
});

test('it builds only the checks named without listing the flake', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['atc-daemon', 'test-utils'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.test-utils',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
      '/nix/store/00000000000000000000000000000000-test-utils.drv^*',
    ].flat(),
  ]);
});

test('it builds the other checks then fails naming impd restore when the kvm device is missing', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['impd-restore', 'atc-daemon'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore needs KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);
});

test('it builds the other checks then fails naming impd restore when the kvm device is not readable and writable', async () => {
  const ctx = await setupTest();

  // QEMU cannot open such a device, and would fall back to emulation
  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o400);

  createStubChecksDocker(ctx.stubDirectory);

  const wrapper = join(ctx.tempDirectory, 'with-file-modes.sh');

  const modeCommands = await writeFileModesScript(wrapper, ctx.script);

  const result = await runBashScript({
    ...ctx,
    script: wrapper,
    args: ['impd-restore', 'atc-daemon'],
    commands: [ctx.commands, modeCommands].flat(),
    env: { KVM_DEVICE: ctx.kvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.kvm} is missing or not readable and writable; impd-restore needs KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);
});

test('it builds the other checks then fails naming every restore check when the kvm device is missing', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['impd-restore', 'atc-daemon', 'impd-restore-boundaries'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore, impd-restore-boundaries need KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);
});

test('it fails naming every restore check and leaves no temp file when it lists the checks without kvm', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {
    checks: 'atc-daemon\nimpd-restore\nimpd-restore-boundaries\n',
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore, impd-restore-boundaries need KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [ctx.docker, ctx.source, ctx.eval].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it fails naming impd restore and builds nothing when it is the only check and kvm is missing', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['impd-restore'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore needs KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([...ctx.git]);
});

test.each([
  ['tank cloud unlock', 'tank-cloud-unlock'],
  ['tank cloud host secrets', 'tank-cloud-host-secrets'],
  ['tank cloud rancher', 'tank-cloud-rancher'],
  ['imp dataset key', 'imp-dataset-key'],
  ['geoffcloud no pool', 'geoffcloud-no-pool'],
  ['network policy', 'network-policy'],
  ['imp cpu weight', 'imp-cpu-weight'],
  ['host cgroup cpu vm', 'host-cgroup-cpu-vm'],
  ['disk read ahead vm', 'disk-read-ahead-vm'],
  ['public front vm', 'public-front-vm'],
  ['atc daemon vm', 'atc-daemon-vm'],
])('it fails naming %s and builds nothing when kvm is missing', async (_spoken, check) => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory);

  const result = await runBashScript({ ...ctx, args: [check], env: { KVM_DEVICE: ctx.noKvm } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; ${check} needs KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([...ctx.git]);
});

test('it stops without building when the flake fails to evaluate', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {
    evalError: 'error: syntax error, unexpected end of file',
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'error: syntax error, unexpected end of file\n',
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([...ctx.git, [ctx.docker, ctx.source, ctx.eval].flat()]);
  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it fails when the flake declares no checks', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, { checks: '\n' });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'run-nixos-checks: the flake declares no checks.x86_64-linux\n',
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([...ctx.git, [ctx.docker, ctx.source, ctx.eval].flat()]);
});

test('it fails with the build when a check fails', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {
    buildError:
      "error: Cannot build '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-atc-daemon-check.drv'.",
  });

  const result = await runBashScript({
    ...ctx,
    args: ['atc-daemon'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "error: Cannot build '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-atc-daemon-check.drv'.\n",
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it stops without building when a check fails to evaluate', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {
    derivationError: "error: attribute 'atc-daemon' missing",
  });

  const result = await runBashScript({
    ...ctx,
    args: ['atc-daemon'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "error: attribute 'atc-daemon' missing\n",
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it writes every check s derivation sorted and builds nothing without kvm', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, { checks: 'impd-restore\natc-daemon\n' });

  const result = await runBashScript({
    ...ctx,
    args: ['--derivations', join(ctx.tempDirectory, 'derivations')],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [ctx.docker, ctx.source, ctx.eval].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.impd-restore',
    ].flat(),
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
  ]);

  const derivationsText = await Bun.file(join(ctx.tempDirectory, 'derivations')).text();

  expect(derivationsText).toBe(
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n/nix/store/00000000000000000000000000000000-impd-restore.drv\n',
  );

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it fails with its usage when derivations names no file', async () => {
  const ctx = await setupTest();

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['--derivations'],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: run-nixos-checks.sh [--derivations <file>] [check…] | --from-derivations <file>\n',
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([]);
});

test('it builds the listed derivations with kvm without evaluating the flake', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o600);

  await writeFile(
    join(ctx.tempDirectory, 'derivations'),
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n/nix/store/00000000000000000000000000000000-impd-restore.drv\n',
  );

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')],
    env: { KVM_DEVICE: ctx.kvm, NIXOS_CHECKS_CPUS: '0-1', NIXOS_CHECKS_MEMORY: '7g' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    [
      ctx.docker,
      ctx.limits,
      '--device',
      `${ctx.kvm}:/dev/kvm`,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
      '/nix/store/00000000000000000000000000000000-impd-restore.drv^*',
    ].flat(),
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it fails and builds nothing from derivations when kvm is missing', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.tempDirectory, 'derivations'),
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n',
  );

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; --from-derivations needs KVM\n`,
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([]);
});

test('it fails with its usage when from derivations names an empty file', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.tempDirectory, 'derivations'), '');

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')],
    env: { KVM_DEVICE: ctx.noKvm },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: run-nixos-checks.sh [--derivations <file>] [check…] | --from-derivations <file>\n',
  });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([]);
});

test('it substitutes from the cache the environment names when it holds a nix cache info', async () => {
  const ctx = await setupTest();

  await mkdir(ctx.cache);
  await writeFile(join(ctx.cache, 'nix-cache-info'), 'StoreDir: /nix/store\n');

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['atc-daemon'],
    env: { KVM_DEVICE: ctx.noKvm, NIXOS_CHECKS_CACHE: ctx.cache },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      '-v',
      `${ctx.cache}:/cache:ro`,
      ctx.store,
      ctx.nix,
      '--option',
      'extra-substituters',
      'file:///cache?trusted=true',
      ctx.buildOptions,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);
});

test('it builds without a substituter when the cache holds no nix cache info', async () => {
  const ctx = await setupTest();

  // a cache restore that missed leaves the folder empty
  await mkdir(ctx.cache);

  createStubChecksDocker(ctx.stubDirectory, {});

  const result = await runBashScript({
    ...ctx,
    args: ['atc-daemon'],
    env: { KVM_DEVICE: ctx.noKvm, NIXOS_CHECKS_CACHE: ctx.cache },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = readStubCalls(ctx.stubDirectory).map((call) =>
    [call.name, call.argv].flat().map((arg) => arg.replace(ctx.tempFolder, 'TMP')),
  );

  expect(calls).toStrictEqual([
    ...ctx.git,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
    [
      ctx.docker,
      ctx.store,
      ctx.build,
      '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
    ].flat(),
  ]);
});
