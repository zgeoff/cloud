import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { runNixieUpdateBackup } from './run-nixie-update-backup.ts';
import { buildStubKubectlNixieBackup } from './src/test-utils/build-stub-kubectl-nixie-backup.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nixie-update-backup-'));

  onTestFinished(() => rm(tempRoot, { recursive: true, force: true }));

  const clock = createFakeClock();
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  // runs the script to its end, moving the clock through each of its sleeps
  const run = async (runner: StubRunner, env: Readonly<Record<string, string>> = {}) => {
    const running = runNixieUpdateBackup({
      env: { NIXIE_UPDATE_IMAGE: 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb', ...env },
      kubeconfig: 'apiVersion: v1\n',
      run: runner.run,
      tempRoot,
      clock,
      printOut,
      printErr,
    });

    let isSettled = false;

    const watch = (async () => {
      try {
        await running;
      } finally {
        isSettled = true;
      }
    })();

    await runClockUntil(clock, () => isSettled, { maxMs: 10_000_000 });
    await watch;

    return running;
  };

  return { tempRoot, printOut, printErr, run };
}

test('it suspends the CronJob, runs one backup from it, and resumes it', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    outcomes: [undefined, 'Complete'],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCode = await ctx.run(runner);

  expect(exitCode).toBe(0);

  expect(runner.calls.map((call) => call.argv.slice(3, 5).join(' '))).toStrictEqual([
    'get cronjob',
    'get statefulset',
    'get cronjob',
    'patch cronjob',
    'get jobs',
    'create job',
    'get job',
    'get job',
    'logs job/nixie-store-backup-update-0',
    'logs job/nixie-store-backup-update-0',
    'patch cronjob',
  ]);

  expect(kubectl.cronJob()).toStrictEqual({ suspend: false, annotations: {} });

  const left = await readdir(ctx.tempRoot);

  expect(left).toBeEmpty();
});

test.each([
  ['a first install', undefined, {}],
  ['an unchanged image', 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb', {}],
  [
    'a release that may roll without one',
    'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    { NIXIE_UPDATE_WITHOUT_BACKUP: '2.0.0' },
  ],
] as const)('it runs no backup for %s', async (_name, liveImage, env) => {
  const ctx = await setupTest();

  const runner = buildStubRunner(buildStubKubectlNixieBackup({ liveImage }).handler);

  const exitCode = await ctx.run(runner, env);

  expect({
    exitCode,
    calls: runner.calls.map((call) => call.argv.slice(3, 5).join(' ')),
  }).toStrictEqual({
    exitCode: 0,
    calls: ['get cronjob', 'get statefulset'],
  });
});

test('it makes its Job only once the nightly Job ends', async () => {
  const ctx = await setupTest();

  const nightly = { name: 'nixie-store-backup-29000000' };

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    earlierJobs: [[nightly], [{ ...nightly, condition: 'Complete' }]],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCode = await ctx.run(runner);

  expect(exitCode).toBe(0);

  expect(runner.calls.map((call) => call.argv.slice(3, 5).join(' ')).slice(4, 7)).toStrictEqual([
    'get jobs',
    'get jobs',
    'create job',
  ]);
});

test('it fails with no Job of its own when an earlier backup never ends', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    earlierJobs: [[{ name: 'nixie-store-backup-manual-1' }]],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCode = await ctx.run(runner);

  expect(exitCode).toBe(1);
  expect(runner.calls.map((call) => call.argv.slice(3, 5).join(' '))).not.toContain('create job');
  expect(kubectl.cronJob().suspend).toBeFalse();

  expect(ctx.printErr).toHaveBeenCalledWith(
    expect.stringContaining('nixie-store-backup-manual-1 still runs'),
  );
});

test('it fails, keeps the Job and resumes the CronJob when the backup fails', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    outcomes: ['Failed'],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCode = await ctx.run(runner);

  expect(exitCode).toBe(1);
  expect(runner.calls.map((call) => call.argv.slice(3, 5).join(' '))).not.toContain('delete job');
  expect(kubectl.cronJob().suspend).toBeFalse();
  expect(ctx.printOut).toHaveBeenCalledWith('log of copy\n');
  expect(ctx.printErr).toHaveBeenCalledWith(expect.stringContaining('nixie has not been updated'));
});

test('it deletes a Job that runs past its time, then resumes the CronJob', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    outcomes: [undefined],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCode = await ctx.run(runner);

  expect(exitCode).toBe(1);

  expect(runner.calls.map((call) => call.argv.slice(3, 5).join(' ')).slice(-2)).toStrictEqual([
    'delete job',
    'patch cronjob',
  ]);
});

test('it leaves a suspension that someone else set', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    suspend: true,
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCode = await ctx.run(runner);

  expect(exitCode).toBe(0);

  expect(runner.calls.map((call) => call.argv.slice(3, 5).join(' '))).not.toContain(
    'patch cronjob',
  );
});

test('it lifts a suspension that an interrupted run left', async () => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    suspend: true,
    annotations: { 'geoff.cloud/suspended-for-update': 'true' },
  });

  await ctx.run(buildStubRunner(kubectl.handler));

  expect(kubectl.cronJob()).toStrictEqual({ suspend: false, annotations: {} });
});

test.each([
  ['an unchanged image', 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb', {}],
  [
    'a waived release',
    'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
    { NIXIE_UPDATE_WITHOUT_BACKUP: '2.0.0' },
  ],
] as const)('it lifts an interrupted suspension for %s', async (_name, liveImage, env) => {
  const ctx = await setupTest();

  const kubectl = buildStubKubectlNixieBackup({
    liveImage,
    suspend: true,
    annotations: { 'geoff.cloud/suspended-for-update': 'true' },
  });

  await ctx.run(buildStubRunner(kubectl.handler), env);

  expect(kubectl.cronJob()).toStrictEqual({ suspend: false, annotations: {} });
});

test.each(['get statefulset', 'get cronjob', 'patch cronjob', 'get jobs', 'create job'])(
  'it fails when the API server refuses %s',
  async (refused) => {
    const ctx = await setupTest();

    const kubectl = buildStubKubectlNixieBackup({
      liveImage: 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa',
      refused,
    });

    const exitCode = await ctx.run(buildStubRunner(kubectl.handler));

    expect(exitCode).toBe(1);
  },
);
