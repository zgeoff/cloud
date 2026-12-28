import { expect, mock, test } from 'bun:test';
import { existsSync, lstatSync, readdirSync, readlinkSync } from 'node:fs';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import type { RunNixOSChecksOptions } from './run-nixos-checks.ts';
import { runNixOSChecks } from './run-nixos-checks.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import type { StubAnswer, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createStubChecksDocker } from './src/test-utils/create-stub-checks-docker.ts';
import { writeFileModesScript } from './src/test-utils/write-file-modes-script.ts';
import { toShellArg } from './to-shell-arg.ts';

// The checkout that git's stand-in names starts empty. No test depends on the machine's /dev/kvm:
// each names its own device, or one that is missing.
async function setupTest() {
  const temp = createTempDir('run-nixos-checks-');
  const repo = join(temp.path, 'repo');
  const scratch = join(temp.path, 'tmp');

  await mkdir(repo);
  await mkdir(scratch);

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

  const pull = ['bash', join(import.meta.dir, 'pull-image.sh'), '-i', image];

  return {
    tempDirectory: temp.path,
    scratch,
    pull,
    repo,
    kvm: join(temp.path, 'kvm'),
    noKvm: join(temp.path, 'no-kvm'),
    cache: join(temp.path, 'cache'),
    sourceCopy: join(temp.path, 'source-copy'),

    git: [['git', 'rev-parse', '--show-toplevel'], ['git', listFiles].flat()],
    listFiles,
    docker: ['docker', 'run', '--rm', '--network', 'host'],
    limits: ['--cpuset-cpus', '0-1', '--memory', '7g', '--memory-swap', '7g'],
    store,
    nix,
    source: [store, '-v', 'TMP/snapshot:/src:ro', '-w', '/src', nix].flat(),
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

    // runs the checks on the files that git lists, with the private folder read as TMP in the calls,
    // and the tar calls that write the snapshot apart from the others; the image's pull succeeds
    // unless the test names its answer
    run: async (
      docker: StubHandler,
      given: Partial<RunNixOSChecksOptions>,
      files: readonly string[] = [],
      pulled: StubAnswer = {},
    ) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const runner = buildStubRunner(
        (call) =>
          call.argv.join(' ') === 'git rev-parse --show-toplevel'
            ? { stdout: `${repo}\n` }
            : undefined,
        (call) =>
          Bun.deepEquals(call.argv, ['git', ...listFiles])
            ? { stdout: files.map((name) => `${name}\0`).join('') }
            : undefined,
        (call) => (Bun.deepEquals(call.argv, pull) ? pulled : undefined),
        buildRealProgramHandler(['tar']),
        docker,
      );

      const exitCode = await runNixOSChecks({
        args: [],
        nixImagePath: join(import.meta.dir, 'nix-image.sh'),
        volume: '',
        kvmDevice: join(temp.path, 'no-kvm'),
        cpus: '',
        memory: '',
        cache: '',
        tempDirectory: scratch,
        runAttached: runner.run,
        printOut,
        printErr,
        ...given,
      });

      const work = new RegExp(`${join(scratch, 'tmp')}\\.[A-Za-z0-9]+`, 'u');

      return {
        output: {
          exitCode,
          stdout: printOut.mock.calls.flat().join(''),
          stderr: printErr.mock.calls.flat().join(''),
        },
        calls: runner.calls
          .filter((call) => call.argv[0] !== 'tar')
          .map((call) => call.argv.map((arg) => arg.replace(work, 'TMP'))),
        tarCalls: runner.calls
          .filter((call) => call.argv[0] === 'tar')
          .map((call) => call.argv.map((arg) => arg.replace(work, 'TMP'))),
      };
    },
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

  const docker = createStubChecksDocker({
    checks: 'atc-daemon\nimpd-restore\nimpd-restore-boundaries\n',
    sourceCopy: ctx.sourceCopy,
  });

  const result = await ctx.run(docker, { args: [], kvmDevice: ctx.kvm }, [
    'nixos/flake.nix',
    'nixos/gone.nix',
    'scripts/untracked.sh',
  ]);

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  // the tar stays inside the private folder, beside the snapshot
  expect(result.tarCalls).toStrictEqual([
    ['tar', '-C', ctx.repo, '--null', '-T', '-', '-cf', 'TMP/snapshot.tar'],
    ['tar', '-C', 'TMP/snapshot', '-xf', 'TMP/snapshot.tar'],
  ]);

  // the deleted nixos/gone.nix and the untracked, ignored notes.txt stay out
  const copied = readdirSync(ctx.sourceCopy, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.sourceCopy, join(entry.parentPath, entry.name)));

  expect(copied.toSorted()).toStrictEqual(['nixos/flake.nix', 'scripts/untracked.sh']);

  const flakeText = await Bun.file(join(ctx.sourceCopy, 'nixos', 'flake.nix')).text();

  expect(flakeText).toBe('tracked\n');
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it caps every nix container at the cpus and memory the environment names', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o600);

  const docker = createStubChecksDocker({ checks: 'atc-daemon\nimpd-restore\n' });

  const result = await ctx.run(docker, { args: [], kvmDevice: ctx.kvm, cpus: '0-1', memory: '7g' });

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['atc-daemon', 'test-utils'],
    kvmDevice: ctx.noKvm,
  });

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['impd-restore', 'atc-daemon'],
    kvmDevice: ctx.noKvm,
  });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore needs KVM\n`,
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

// root ignores file modes, so this case runs the script itself with root's override dropped
test('it builds the other checks then fails naming impd restore when the kvm device is not readable and writable', async () => {
  const ctx = await setupTest();

  // QEMU cannot open such a device, and would fall back to emulation
  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o400);

  const stubDirectory = join(ctx.tempDirectory, 'bin');

  createStubBin(stubDirectory, 'git', {
    answers: [
      { args: ['rev-parse', '--show-toplevel'], stdout: `${ctx.repo}\n` },
      { args: ctx.listFiles },
    ],
  });

  const docker = createStubBin(stubDirectory, 'docker', {
    answers: [
      { args: ['image', 'inspect'], stdout: `sha256:${'0'.repeat(64)}\n` },
      {
        args: ['run'],
        stdout: '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n',
      },
      { args: ['run'] },
    ],
  });

  const script = join(ctx.tempDirectory, 'run.sh');
  const wrapper = join(ctx.tempDirectory, 'with-file-modes.sh');

  await writeFile(
    script,
    `exec ${toShellArg(process.execPath)} ${toShellArg(join(import.meta.dir, 'run-nixos-checks.ts'))} "$@"\n`,
  );

  const modeCommands = await writeFileModesScript(wrapper, script);

  const result = await runBashScript({
    tempDirectory: ctx.tempDirectory,
    stubDirectory,
    script: wrapper,
    args: ['impd-restore', 'atc-daemon'],
    commands: ['tar', 'bash', ...modeCommands],
    env: { KVM_DEVICE: ctx.kvm },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.kvm} is missing or not readable and writable; impd-restore needs KVM\n`,
  });

  expect(docker.readCalls().map((call) => call.argv.at(-1))).toStrictEqual([
    ctx.nix[0],
    'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv^*',
  ]);
});

test('it builds the other checks then fails naming every restore check when the kvm device is missing', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['impd-restore', 'atc-daemon', 'impd-restore-boundaries'],
    kvmDevice: ctx.noKvm,
  });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore, impd-restore-boundaries need KVM\n`,
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  const docker = createStubChecksDocker({
    checks: 'atc-daemon\nimpd-restore\nimpd-restore-boundaries\n',
  });

  const result = await ctx.run(docker, { args: [], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore, impd-restore-boundaries need KVM\n`,
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it fails naming impd restore and builds nothing when it is the only check and kvm is missing', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, { args: ['impd-restore'], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; impd-restore needs KVM\n`,
  });

  expect(result.calls).toStrictEqual([...ctx.git]);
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
  ['home copy vm', 'home-copy-vm'],
  ['impd local health vm', 'impd-local-health-vm'],
  ['drift check vm', 'drift-check-vm'],
  ['textfile records vm', 'textfile-records-vm'],
  ['bridge relays vm', 'bridge-relays-vm'],
  ['agent image build switch vm', 'agent-image-build-switch-vm'],
  ['git mirror vm', 'git-mirror-vm'],
  ['github mirror vm', 'github-mirror-vm'],
  ['pc backup vm', 'pc-backup-vm'],
  ['host state backup vm', 'host-state-backup-vm'],
])('it fails naming %s and builds nothing when kvm is missing', async (_spoken, check) => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, { args: [check], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; ${check} needs KVM\n`,
  });

  expect(result.calls).toStrictEqual([...ctx.git]);
});

test('it stops without building when the flake fails to evaluate', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker({
    evalError: 'error: syntax error, unexpected end of file',
  });

  const result = await ctx.run(docker, { args: [], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'error: syntax error, unexpected end of file\n',
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
    [ctx.docker, ctx.source, ctx.eval].flat(),
  ]);

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it fails when the flake declares no checks', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker({ checks: '\n' });

  const result = await ctx.run(docker, { args: [], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'run-nixos-checks: the flake declares no checks.x86_64-linux\n',
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
    [ctx.docker, ctx.source, ctx.eval].flat(),
  ]);
});

test('it fails with the build when a check fails', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker({
    buildError:
      "error: Cannot build '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-atc-daemon-check.drv'.",
  });

  const result = await ctx.run(docker, { args: ['atc-daemon'], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "error: Cannot build '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-atc-daemon-check.drv'.\n",
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it stops without building when a check fails to evaluate', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker({
    derivationError: "error: attribute 'atc-daemon' missing",
  });

  const result = await ctx.run(docker, { args: ['atc-daemon'], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "error: attribute 'atc-daemon' missing\n",
  });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
    [
      ctx.docker,
      ctx.source,
      ctx.pathInfo,
      'path:/src?dir=nixos#checks.x86_64-linux.atc-daemon',
    ].flat(),
  ]);

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it writes every check s derivation sorted and builds nothing without kvm', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker({ checks: 'impd-restore\natc-daemon\n' });

  const result = await ctx.run(docker, {
    args: ['--derivations', join(ctx.tempDirectory, 'derivations')],
    kvmDevice: ctx.noKvm,
  });

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it fails with its usage when derivations names no file', async () => {
  const ctx = await setupTest();

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, { args: ['--derivations'], kvmDevice: ctx.noKvm });

  expect(result.output).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: run-nixos-checks.ts [--derivations <file>] [check…] | --from-derivations <file>\n',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it builds the listed derivations with kvm without evaluating the flake', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o600);

  await writeFile(
    join(ctx.tempDirectory, 'derivations'),
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n/nix/store/00000000000000000000000000000000-impd-restore.drv\n',
  );

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')],
    kvmDevice: ctx.kvm,
    cpus: '0-1',
    memory: '7g',
  });

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ctx.pull,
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

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it builds nothing from derivations when the image fails to pull', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kvm, '');
  await chmod(ctx.kvm, 0o600);

  await writeFile(
    join(ctx.tempDirectory, 'derivations'),
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n',
  );

  const result = await ctx.run(
    createStubChecksDocker(),
    { args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')], kvmDevice: ctx.kvm },
    [],
    { exitCode: 1, stderr: 'pull failed\n' },
  );

  expect(result.output).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'pull failed\n' });
  expect(result.calls).toStrictEqual([ctx.pull]);
});

test('it evaluates nothing when the image fails to pull', async () => {
  const ctx = await setupTest();

  const result = await ctx.run(
    createStubChecksDocker({ checks: 'atc-daemon\n' }),
    { args: [] },
    [],
    { exitCode: 1, stderr: 'pull failed\n' },
  );

  expect(result.output).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'pull failed\n' });
  expect(result.calls).toStrictEqual([...ctx.git, ctx.pull]);
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it fails and builds nothing from derivations when kvm is missing', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.tempDirectory, 'derivations'),
    '/nix/store/00000000000000000000000000000000-atc-daemon.drv\n',
  );

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')],
    kvmDevice: ctx.noKvm,
  });

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-nixos-checks: ${ctx.noKvm} is missing or not readable and writable; --from-derivations needs KVM\n`,
  });

  expect(result.calls).toStrictEqual([]);
});

test('it fails with its usage when from derivations names an empty file', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.tempDirectory, 'derivations'), '');

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['--from-derivations', join(ctx.tempDirectory, 'derivations')],
    kvmDevice: ctx.noKvm,
  });

  expect(result.output).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: run-nixos-checks.ts [--derivations <file>] [check…] | --from-derivations <file>\n',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it substitutes from the cache the environment names when it holds a nix cache info', async () => {
  const ctx = await setupTest();

  await mkdir(ctx.cache);
  await writeFile(join(ctx.cache, 'nix-cache-info'), 'StoreDir: /nix/store\n');

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['atc-daemon'],
    kvmDevice: ctx.noKvm,
    cache: ctx.cache,
  });

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker, {
    args: ['atc-daemon'],
    kvmDevice: ctx.noKvm,
    cache: ctx.cache,
  });

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...ctx.git,
    ctx.pull,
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

test('it keeps a symlink in the snapshot as a symlink, one with no target included', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.repo, 'flake.nix'), 'tracked\n');
  await symlink('flake.nix', join(ctx.repo, 'linked.nix'));
  await symlink('nowhere', join(ctx.repo, 'dangling.nix'));

  const docker = createStubChecksDocker({ sourceCopy: ctx.sourceCopy });

  const result = await ctx.run(docker, { args: ['atc-daemon'] }, [
    'flake.nix',
    'linked.nix',
    'dangling.nix',
  ]);

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect({
    file: lstatSync(join(ctx.sourceCopy, 'flake.nix')).isFile(),
    linked: readlinkSync(join(ctx.sourceCopy, 'linked.nix')),
    dangling: readlinkSync(join(ctx.sourceCopy, 'dangling.nix')),
  }).toStrictEqual({ file: true, linked: 'flake.nix', dangling: 'nowhere' });
});

// a terminal's Ctrl-C reaches the whole group, and a kill reaches the script alone
test.each([
  { signal: 'SIGINT', group: true },
  { signal: 'SIGTERM', group: false },
] as const)('it removes the snapshot and ends by the signal on $signal', async (row) => {
  const ctx = await setupTest();

  const bin = join(ctx.tempDirectory, 'bin');
  const started = join(ctx.tempDirectory, 'started');

  await mkdir(bin);

  await writeFile(
    join(bin, 'git'),
    `#!/bin/sh\n[ "$1" = rev-parse ] && echo ${toShellArg(ctx.repo)}\nexit 0\n`,
    { mode: 0o755 },
  );

  // it holds the image, so the signal comes during the evaluation's run
  await writeFile(
    join(bin, 'docker'),
    `#!/bin/sh\n[ "$1" = image ] && exit 0\necho started > ${toShellArg(started)}\nexec sleep 30\n`,
    { mode: 0o755 },
  );

  await using checks = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'run-nixos-checks.ts'), 'atc-daemon'],
    {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: ctx.tempDirectory, TMPDIR: ctx.scratch },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    },
  );

  await waitFor(() => {
    expect(existsSync(started)).toBeTrue();
  });

  const target = row.group ? -checks.pid : checks.pid;

  process.kill(target, row.signal);

  const [stdout, stderr] = await Promise.all([
    checks.stdout.text(),
    checks.stderr.text(),
    checks.exited,
  ]);

  expect({ signal: checks.signalCode, stdout, stderr }).toStrictEqual({
    signal: row.signal,
    stdout: '',
    stderr: '',
  });

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});
