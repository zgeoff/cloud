import { expect, onTestFinished, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runProcess } from '../../../scripts/run-process.ts';
import { removeProcessTree } from '../../../scripts/src/test-utils/remove-process-tree.ts';
import { runBashScript } from '../../../scripts/src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('install-checkout-packages-');
  const script = join(temp.path, 'run.sh');
  const repo = join(temp.path, 'repo');

  // the hook runs under sh, as the image's managed settings run it, so CI runs it with dash
  await writeFile(script, 'exec sh "$@"\n');
  await mkdir(repo);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    repo,
    hook: join(import.meta.dir, 'install-checkout-packages.sh'),

    // what the hook and the install it starts run, besides bun
    commands: [
      'sh',
      'mktemp',
      'sha256sum',
      'cut',
      'setsid',
      'flock',
      'timeout',
      'sleep',
      'cat',
      'mv',
      'rm',
      'jq',
    ],
  };
}

test('it runs a frozen install in a locked checkout without node modules', async () => {
  const ctx = await setupTest();

  const bun = createStubBin(ctx.stubDirectory, 'bun', {
    answers: [{ args: ['install', '--frozen-lockfile'], stdout: '3 packages installed\n' }],
  });

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.hook],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '3 packages installed\n' });

  expect(bun.readCalls().map((call) => ({ cwd: call.cwd, argv: call.argv }))).toStrictEqual([
    { cwd: ctx.repo, argv: ['install', '--frozen-lockfile'] },
  ]);
});

test('it keeps the node modules of a checkout that has them', async () => {
  const ctx = await setupTest();

  const bun = createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');
  await mkdir(join(ctx.repo, 'node_modules'));

  const result = await runBashScript({
    ...ctx,
    args: [ctx.hook],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(bun.readCalls()).toStrictEqual([]);
});

test('it installs nothing in a checkout without a bun lock', async () => {
  const ctx = await setupTest();

  const bun = createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  await writeFile(join(ctx.repo, 'package.json'), '{}\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.hook],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(bun.readCalls()).toStrictEqual([]);
});

test('it installs nothing without a project folder', async () => {
  const ctx = await setupTest();

  const bun = createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.hook],
    env: {},
    cwd: ctx.repo,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(bun.readCalls()).toStrictEqual([]);
});

test('it tells the session to install when the frozen install fails', async () => {
  const ctx = await setupTest();

  const bun = createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: ['install', '--frozen-lockfile'],
        exitCode: 1,
        stderr: 'error: lockfile had changes, but lockfile is frozen\n',
      },
    ],
  });

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.hook],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  const output: unknown = JSON.parse(result.stdout);

  expect({ exitCode: result.exitCode, stderr: result.stderr, output }).toStrictEqual({
    exitCode: 0,
    stderr: 'error: lockfile had changes, but lockfile is frozen\n',
    output: {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `install-checkout-packages: \`bun install --frozen-lockfile\` failed in ${ctx.repo}, so its hooks may import other package versions than its bun.lock pins; run the install before you rely on them.`,
      },
    },
  });

  expect(bun.readCalls().map((call) => ({ cwd: call.cwd, argv: call.argv }))).toStrictEqual([
    { cwd: ctx.repo, argv: ['install', '--frozen-lockfile'] },
  ]);
});

test('it removes the node modules that a failed install leaves', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    script: '#!/bin/sh\nmkdir -p node_modules/half\nexit 1\n',
  });

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.hook],
    commands: [...ctx.commands, 'mkdir'],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  expect(existsSync(join(ctx.repo, 'node_modules'))).toBeFalse();
  expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);

  const output: unknown = JSON.parse(result.stdout);

  expect(output).toHaveProperty('hookSpecificOutput.hookEventName');
});

test('it finishes the install after the hook is killed', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    script:
      '#!/bin/sh\ntouch "$TMPDIR/bun-started"\nread -r _ < "$TMPDIR/../finish"\nmkdir -p node_modules/done\n',
  });

  const fifo = join(ctx.tempDirectory, 'finish');

  await runProcess(['mkfifo', fifo]);

  // opened to read and write, so the open never waits for the install, and the close ends its read
  const finish = await open(fifo, 'r+');

  onTestFinished(() => finish.close());

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');

  // names the process to kill, then becomes the hook
  await writeFile(ctx.script, 'echo "$$" > "$1"\nshift\nexec sh "$@"\n');

  const pidFile = join(ctx.tempDirectory, 'hook-pid');

  const run = runBashScript({
    ...ctx,
    args: [pidFile, ctx.hook],
    commands: [...ctx.commands, 'touch', 'mkdir'],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  await waitFor(() => {
    expect(existsSync(join(ctx.tempDirectory, 'tmp', 'bun-started'))).toBeTrue();
  });

  // Claude Code kills a background hook with every process it started
  const hookPid = await Bun.file(pidFile).text();

  removeProcessTree(Number(hookPid));

  const result = await run;

  expect(result).toHaveProperty('exitCode', 137);

  // the install waits for this line, so it finishes only after the hook is dead
  await finish.write('\n');

  await waitFor(() => {
    expect(existsSync(join(ctx.repo, 'node_modules', 'done'))).toBeTrue();
  });
});

test('it leaves the checkout to an install that another session holds', async () => {
  const ctx = await setupTest();

  const bun = createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  await writeFile(join(ctx.repo, 'bun.lock'), '{}\n');

  // holds the checkout's lock, as the other session's install does, while the hook runs
  await writeFile(ctx.script, 'exec flock "$1" sh "$2"\n');

  const digest = createHash('sha256').update(ctx.repo).digest('hex').slice(0, 16);
  const lock = join(ctx.tempDirectory, 'tmp', `install-checkout-packages.${digest}.lock`);

  const result = await runBashScript({
    ...ctx,
    args: [lock, ctx.hook],
    env: { CLAUDE_PROJECT_DIR: ctx.repo },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(bun.readCalls()).toStrictEqual([]);
});
