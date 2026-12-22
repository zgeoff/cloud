import { expect, test } from 'bun:test';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubBashSsh } from './src/test-utils/create-stub-bash-ssh.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// runs a copy of ops.sh in repo/, beside a switch-geoffcloud.sh that only reaches its stand-in,
// so no verb starts a real script of this checkout. The stand-in has no .sh name, because bun runs
// a .sh file as a shell script
async function setupTest() {
  const temp = createTempDir('ops-');
  const stubDirectory = join(temp.path, 'bin');
  const repo = join(temp.path, 'repo');

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await mkdir(join(repo, 'infra'));
  await copyFile(join(import.meta.dir, 'ops.sh'), join(repo, 'scripts', 'ops.sh'));

  await writeFile(
    join(repo, 'scripts', 'switch-geoffcloud.sh'),
    `exec '${join(stubDirectory, 'switch-geoffcloud')}' "$@"\n`,
  );

  return {
    tempDirectory: temp.path,
    stubDirectory,
    repo,
    infra: join(repo, 'infra'),
    script: join(repo, 'scripts', 'ops.sh'),
    hostDirectory: join(temp.path, 'host'),
    hostStubDirectory: join(temp.path, 'host-bin'),
    commands: ['bash', 'dirname', 'jq'],
    env: {},

    // the call that lists the Main runs of a push in one status
    listRuns: (status: string) => [
      'run',
      'list',
      '-R',
      'zgeoff/cloud',
      '--workflow',
      'main.yml',
      '--event',
      'push',
      '--status',
      status,
      '-L',
      '100',
      '--json',
      'status,url',
    ],
  };
}

test('it switch host runs switch geoffcloud with its flag and passes its failure through', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'switch-geoffcloud', {
    answers: [{ args: [], exitCode: 1, stderr: 'the build printed no system path\n' }],
  });

  // the copy of ops.sh cds into the repo before it runs the verb's command
  const result = await runBashScript({
    ...ctx,
    args: ['switch-host', '--stop-ordinary-page-imps'],
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'the build printed no system path\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { name: 'switch-geoffcloud', argv: ['--stop-ordinary-page-imps'], cwd: ctx.repo },
  ]);
});

test('it main run dispatches on main by default', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    // gh workflow run prints the new run's URL on stdout; gh help workflow run
    answers: [
      {
        args: ['workflow', 'run', 'main.yml', '-R', 'zgeoff/cloud', '--ref', 'main'],
        stdout: 'https://github.com/zgeoff/cloud/actions/runs/44\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['main-run'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/44\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'gh', argv: ['workflow', 'run', 'main.yml', '-R', 'zgeoff/cloud', '--ref', 'main'] },
  ]);
});

test('it main run dispatches on the branch it is given', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    // gh workflow run prints the new run's URL on stdout; gh help workflow run
    answers: [
      {
        args: ['workflow', 'run', 'main.yml', '-R', 'zgeoff/cloud', '--ref', 'rename-backup-unit'],
        stdout: 'https://github.com/zgeoff/cloud/actions/runs/45\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['main-run', 'rename-backup-unit'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/45\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    {
      name: 'gh',
      argv: ['workflow', 'run', 'main.yml', '-R', 'zgeoff/cloud', '--ref', 'rename-backup-unit'],
    },
  ]);
});

test('it main run names the slow tests with tests', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    // gh workflow run prints the new run's URL on stdout; gh help workflow run
    answers: [
      {
        args: [
          'workflow',
          'run',
          'main.yml',
          '-R',
          'zgeoff/cloud',
          '--ref',
          'main',
          '-f',
          'tests=nixos-checks provider',
        ],
        stdout: 'https://github.com/zgeoff/cloud/actions/runs/46\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['main-run', '--tests', 'nixos-checks provider'],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/46\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    {
      name: 'gh',
      argv: [
        'workflow',
        'run',
        'main.yml',
        '-R',
        'zgeoff/cloud',
        '--ref',
        'main',
        '-f',
        'tests=nixos-checks provider',
      ],
    },
  ]);
});

test('it main run exits 2 without a call for an empty tests list', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['main-run', '--tests', ''] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "usage: ops.sh main-run [--tests '<job names>'] [<branch>]\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it preview runs the preview script from the repo root with its flags', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [{ args: [], stdout: 'Resources:\n    42 unchanged\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['preview', '--refresh'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    42 unchanged\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ name: 'bun', argv: ['run', 'preview', '--', '--refresh'], cwd: ctx.repo }]);
});

test('it up refuses naming each deploy prod run that is in progress or waiting', async () => {
  const ctx = await setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: ctx.listRuns('in_progress'),
        stdout:
          '[{"status":"in_progress","url":"https://github.com/zgeoff/cloud/actions/runs/42"}]\n',
      },
      { args: ctx.listRuns('queued'), stdout: '[]\n' },
      {
        args: ctx.listRuns('waiting'),
        stdout: '[{"status":"waiting","url":"https://github.com/zgeoff/cloud/actions/runs/46"}]\n',
      },
      { args: ctx.listRuns('pending'), stdout: '[]\n' },
      { args: ctx.listRuns('requested'), stdout: '[]\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['up', '--yes'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'ops: a Main run of a push has not completed; wait for it, then run the verb again:\n  in_progress https://github.com/zgeoff/cloud/actions/runs/42\n  waiting https://github.com/zgeoff/cloud/actions/runs/46\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { name: 'gh', argv: ctx.listRuns('in_progress'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('queued'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('waiting'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('pending'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('requested'), cwd: ctx.tempDirectory },
  ]);
});

test('it up runs the up script from the repo root when no deploy prod run is unfinished', async () => {
  const ctx = await setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      { args: ctx.listRuns('in_progress'), stdout: '[]\n' },
      { args: ctx.listRuns('queued'), stdout: '[]\n' },
      { args: ctx.listRuns('waiting'), stdout: '[]\n' },
      { args: ctx.listRuns('pending'), stdout: '[]\n' },
      { args: ctx.listRuns('requested'), stdout: '[]\n' },
    ],
  });

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [{ args: [], stdout: 'Update succeeded\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['up', '--yes'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'Update succeeded\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { name: 'gh', argv: ctx.listRuns('in_progress'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('queued'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('waiting'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('pending'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('requested'), cwd: ctx.tempDirectory },
    { name: 'bun', argv: ['run', 'up', '--', '--yes'], cwd: ctx.repo },
  ]);
});

test('it up stops with gh s error and exit when gh cannot list the runs', async () => {
  const ctx = await setupTest();

  // gh exits 4 with this message when it holds no token; gh help exit-codes, gh help environment
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: [],
        exitCode: 4,
        stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['up', '--yes'] });

  expect(result).toStrictEqual({
    exitCode: 4,
    stdout: '',
    stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ name: 'gh', argv: [...ctx.listRuns('in_progress')], cwd: ctx.tempDirectory }]);
});

test('it switch agent image runs the switch script with the image', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [{ args: [], stdout: 'the cloud target already runs agent-7c1e2d4\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['switch-agent-image', 'agent-7c1e2d4'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'the cloud target already runs agent-7c1e2d4\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    {
      name: 'bun',
      argv: [join(ctx.repo, 'scripts/switch-agent-image.ts'), 'agent-7c1e2d4'],
      cwd: ctx.repo,
    },
  ]);
});

test('it host runs the command on geoffcloud with the caller s stdin', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@geoffcloud',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  const result = await runBashScript({
    ...ctx,
    args: ['host', 'bash -c "install -m 600 /dev/stdin drop && cat drop"'],
    stdin: 'a value sent on stdin\n',
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'a value sent on stdin\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'bash -c "install -m 600 /dev/stdin drop && cat drop"',
    ],
  ]);
});

test('it host runs the command on the host GEOFFCLOUD HOST names and passes its exit through', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@cloud-staging',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  const result = await runBashScript({
    ...ctx,
    args: ['host', 'bash -c "echo inactive; exit 3"'],
    env: { GEOFFCLOUD_HOST: 'root@cloud-staging' },
  });

  expect(result).toStrictEqual({ exitCode: 3, stdout: 'inactive\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@cloud-staging', 'bash -c "echo inactive; exit 3"'],
  ]);
});

test('it host exits 2 without a call when the command is missing', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['host'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "usage: ops.sh host '<remote command>'\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it cancel prod lock runs pulumi cancel on prod from infra when no deploy prod run is unfinished', async () => {
  const ctx = await setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      { args: ctx.listRuns('in_progress'), stdout: '[]\n' },
      { args: ctx.listRuns('queued'), stdout: '[]\n' },
      { args: ctx.listRuns('waiting'), stdout: '[]\n' },
      { args: ctx.listRuns('pending'), stdout: '[]\n' },
      { args: ctx.listRuns('requested'), stdout: '[]\n' },
    ],
  });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [{ args: [], stdout: "The currently running update for 'prod' has been canceled!\n" }],
  });

  const result = await runBashScript({ ...ctx, args: ['cancel-prod-lock', '--yes'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: "The currently running update for 'prod' has been canceled!\n",
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { name: 'gh', argv: ctx.listRuns('in_progress'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('queued'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('waiting'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('pending'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('requested'), cwd: ctx.tempDirectory },
    {
      name: 'op',
      argv: ['run', '--env-file=../.env', '--', 'pulumi', 'cancel', '--stack', 'prod', '--yes'],
      cwd: ctx.infra,
    },
  ]);
});

test('it cancel prod lock refuses while a deploy prod run is queued', async () => {
  const ctx = await setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      { args: ctx.listRuns('in_progress'), stdout: '[]\n' },
      {
        args: ctx.listRuns('queued'),
        stdout: '[{"status":"queued","url":"https://github.com/zgeoff/cloud/actions/runs/43"}]\n',
      },
      { args: ctx.listRuns('waiting'), stdout: '[]\n' },
      { args: ctx.listRuns('pending'), stdout: '[]\n' },
      { args: ctx.listRuns('requested'), stdout: '[]\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['cancel-prod-lock', '--yes'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'ops: a Main run of a push has not completed; wait for it, then run the verb again:\n  queued https://github.com/zgeoff/cloud/actions/runs/43\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    { name: 'gh', argv: ctx.listRuns('in_progress'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('queued'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('waiting'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('pending'), cwd: ctx.tempDirectory },
    { name: 'gh', argv: ctx.listRuns('requested'), cwd: ctx.tempDirectory },
  ]);
});

test('it dry run prints the check and the command and runs neither', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['cancel-prod-lock', '--dry-run', '--yes'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `check: no Main run of a push of zgeoff/cloud is queued or in progress\nrun in ${ctx.infra}: op run --env-file=../.env -- pulumi cancel --stack prod --yes\n`,
    stderr: '',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it exits 2 with the verbs for an unknown verb', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['destroy'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: ops.sh <verb> [--dry-run] [<argument>…], where <verb> is one of: switch-host main-run preview up switch-agent-image host cancel-prod-lock store-nixie-verify-kubeconfig\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it store nixie verify kubeconfig runs the store script and passes its failure through', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'write-nixie-verify-kubeconfig: kubectl minted no token for nixie-verify (exit 1)\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['store-nixie-verify-kubeconfig'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'write-nixie-verify-kubeconfig: kubectl minted no token for nixie-verify (exit 1)\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      cwd: call.cwd,
    })),
  ).toStrictEqual([
    {
      name: 'bun',
      argv: [join(ctx.repo, 'scripts/write-nixie-verify-kubeconfig.ts')],
      cwd: ctx.repo,
    },
  ]);
});

test('it store nixie verify kubeconfig exits 2 without a call for an argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['store-nixie-verify-kubeconfig', '90d'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: ops.sh store-nixie-verify-kubeconfig\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it has a package script for each verb and none other', async () => {
  const ctx = await setupTest();

  // with no verb it only prints the usage that names the verbs
  const usage = await runBashScript({ ...ctx, args: [] });
  const manifest = await import('../package.json');

  const verbs = usage.stderr
    .replace(/^.*one of: /u, '')
    .trim()
    .split(' ');

  expect(
    Object.entries(manifest.scripts).filter(([name]) => name.startsWith('ops:')),
  ).toStrictEqual(verbs.map((verb) => [`ops:${verb}`, `bash scripts/ops.sh ${verb}`]));
});
