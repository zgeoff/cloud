import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { runSandboxImageJob } from './run-sandbox-image-job.ts';
import { buildStubKubectlJob } from './src/test-utils/build-stub-kubectl-job.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const tempRoot = await mkdtemp(join(tmpdir(), 'sandbox-image-job-'));

  onTestFinished(() => rm(tempRoot, { recursive: true, force: true }));

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { tempRoot, printOut, printErr };
}

test('it creates the script ConfigMap and the Job, waits for the Job to complete, and removes the ConfigMap', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[], [{ type: 'Complete', status: 'True' }]],
    logs: 'held nixie-fetch-77aa88bb99cc\nadded nixie-conversation-5c0ffee0aa11\n',
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job","metadata":{"generateName":"nixie-sandbox-images-"}}',
      }),
    },
    kubeconfig: 'apiVersion: v1\nkind: Config\n',
    run: runner.run,
    readScript: () => Promise.resolve('console.log("bundled");\n'),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(0);

  expect(runner.calls.map((call) => [call.argv, call.stdin])).toStrictEqual([
    [
      [
        'kubectl',
        'delete',
        'configmap',
        'nixie-sandbox-images',
        '--namespace',
        'nixie',
        '--ignore-not-found',
      ],
      '',
    ],
    [
      ['kubectl', 'create', '--filename', '-'],
      JSON.stringify({
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: 'nixie-sandbox-images', namespace: 'nixie' },
        data: { 'add-sandbox-images.js': 'console.log("bundled");\n' },
      }),
    ],
    [
      ['kubectl', 'create', '--filename', '-', '--output', 'name'],
      '{"kind":"Job","metadata":{"generateName":"nixie-sandbox-images-"}}',
    ],
    [
      [
        'kubectl',
        'get',
        '--output',
        'json',
        'job.batch/nixie-sandbox-images-x7k2p',
        '--namespace',
        'nixie',
      ],
      '',
    ],
    [
      [
        'kubectl',
        'get',
        '--output',
        'json',
        'job.batch/nixie-sandbox-images-x7k2p',
        '--namespace',
        'nixie',
      ],
      '',
    ],
    [['kubectl', 'logs', 'job.batch/nixie-sandbox-images-x7k2p', '--namespace', 'nixie'], ''],
    [
      [
        'kubectl',
        'delete',
        'configmap',
        'nixie-sandbox-images',
        '--namespace',
        'nixie',
        '--ignore-not-found',
      ],
      '',
    ],
  ]);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['run-sandbox-image-job: started job.batch/nixie-sandbox-images-x7k2p\n'],
    ['held nixie-fetch-77aa88bb99cc\nadded nixie-conversation-5c0ffee0aa11\n'],
    ["run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p added nixie's sandbox images\n"],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
  expect(kubectl.configMaps).toBeEmpty();
});

test('it hands kubectl the kubeconfig in a file only its user reads, and removes the file after', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[{ type: 'Complete', status: 'True' }]],
    logs: '',
  });

  const runner = buildStubRunner(kubectl.handler);

  const pendingJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig:
      'apiVersion: v1\nkind: Config\nusers: [{name: admin, user: {token: kube-token-for-tests}}]\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let pendingSettled = false;

  const pendingWatch = (async () => {
    try {
      await pendingJob;
    } catch {
      // the await of the job below throws it
    }

    pendingSettled = true;
  })();

  await runClockUntil(clock, () => pendingSettled, { maxMs: 1_000_000 });
  await pendingWatch;
  await pendingJob;

  const leftover = await readdir(ctx.tempRoot);

  expect(kubectl.kubeconfigs).toStrictEqual(
    Array.from({ length: 6 }, () => ({
      text: 'apiVersion: v1\nkind: Config\nusers: [{name: admin, user: {token: kube-token-for-tests}}]\n',
      mode: 0o600,
    })),
  );

  expect(
    runner.calls.filter(
      (call) => call.argv.join(' ').includes('kube-token') || call.stdin.includes('kube-token'),
    ),
  ).toStrictEqual([]);

  expect(leftover).toStrictEqual([]);
});

test('it exits 1, prints the logs, and removes the ConfigMap when the Job fails', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }]],
    logs: 'run-sandbox-image-add: impd did not add the image nixie-conversation-5c0ffee0aa11\n',
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: impd did not add the image nixie-conversation-5c0ffee0aa11\n'],
    [
      "run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p failed (BackoffLimitExceeded), so nixie's sandbox images are not all in impd and nixie does not roll\n",
    ],
  ]);

  expect(kubectl.configMaps).toBeEmpty();
});

test("it reports a refused removal of the ConfigMap with kubectl's exit and error, and keeps the Job's outcome", async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[{ type: 'Complete', status: 'True' }]],
    logs: 'added nixie-conversation-5c0ffee0aa11\n',
    refusedDeletes: [1],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(0);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-job: kubectl could not remove the ConfigMap nixie-sandbox-images (exit 1), so the next run removes it: Error from server (Forbidden): configmaps "nixie-sandbox-images" is forbidden: User "deploy" cannot delete resource "configmaps" in API group "" in the namespace "nixie"\n',
    ],
  ]);

  expect([...kubectl.configMaps]).toStrictEqual(['nixie-sandbox-images']);
});

test("it exits 1 and prints the log it followed while the pod ran when the Job's deadline passes and takes the pod", async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[], [], [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }]],
    readyFromGet: 1,
    deadlineSeconds: 900,
    followedLog: {
      stdout:
        'held nixie-fetch-77aa88bb99cc\nadding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
    },
    logs: '',
    isPodGone: true,
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect({
    exitCode,
    follows: runner.calls
      .filter((call) => call.argv.includes('--follow'))
      .map((call) => call.options.timeoutMs),
    printedErr: ctx.printErr.mock.calls,
  }).toStrictEqual({
    exitCode: 1,
    follows: [960_000],
    printedErr: [
      [
        'held nixie-fetch-77aa88bb99cc\nadding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
      ],
      [
        "run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p failed (DeadlineExceeded), so nixie's sandbox images are not all in impd and nixie does not roll\n",
      ],
    ],
  });
});

test('it prints the follow, and reads it only once, when the Job completes after its pod ran', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[], [{ type: 'Complete', status: 'True' }]],
    readyFromGet: 0,
    followedLog: { stdout: 'added nixie-conversation-5c0ffee0aa11\n' },
    logs: '',
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect({
    exitCode,
    logReads: runner.calls.filter((call) => call.argv[1] === 'logs').map((call) => call.argv),
    printed: ctx.printOut.mock.calls,
  }).toStrictEqual({
    exitCode: 0,
    logReads: [
      [
        'kubectl',
        'logs',
        '--follow',
        'job.batch/nixie-sandbox-images-x7k2p',
        '--namespace',
        'nixie',
      ],
    ],
    printed: [
      ['run-sandbox-image-job: started job.batch/nixie-sandbox-images-x7k2p\n'],
      ['added nixie-conversation-5c0ffee0aa11\n'],
      [
        "run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p added nixie's sandbox images\n",
      ],
    ],
  });
});

test("it prints the pod's log when the follow breaks off before the Job fails", async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[], [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }]],
    readyFromGet: 0,
    followedLog: {
      stdout: 'held nixie-fetch-77aa88bb99cc\n',
      breakError: 'error: http2: client connection lost\n',
    },
    logs: 'held nixie-fetch-77aa88bb99cc\nadding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'held nixie-fetch-77aa88bb99cc\nadding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
    ],
    [
      "run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p failed (BackoffLimitExceeded), so nixie's sandbox images are not all in impd and nixie does not roll\n",
    ],
  ]);
});

test("it reports a failed read of the Job with kubectl's exit and error, and waits on for the outcome", async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[{ type: 'Complete', status: 'True' }]],
    logs: 'added nixie-fetch-77aa88bb99cc\n',
    refusedGets: [0],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(0);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-job: the Job could not be read (exit 1): Error from server (InternalError): an error on the server ("etcdserver: request timed out") has prevented the request from succeeding (get jobs.batch nixie-sandbox-images-x7k2p)\n',
    ],
  ]);

  expect(clock.delays).toStrictEqual([5000]);
});

test('it exits 1 after three failed reads of the Job in a row, with no wait to the deadline', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    refusedGets: [0, 1, 2],
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(1);
  expect(clock.delays).toStrictEqual([5000, 5000]);

  expect(ctx.printErr.mock.calls.at(-1)).toStrictEqual([
    'run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p could not be read (exit 1): Error from server (InternalError): an error on the server ("etcdserver: request timed out") has prevented the request from succeeding (get jobs.batch nixie-sandbox-images-x7k2p), so nixie\'s sandbox images are not all in impd and nixie does not roll\n',
  ]);
});

test('it exits 1 with no Job when kubectl cannot create the ConfigMap', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const runner = buildStubRunner(
    (call) => (call.argv[1] === 'delete' ? { stdout: '' } : undefined),
    (call) =>
      call.argv[1] === 'create'
        ? {
            exitCode: 1,
            stderr:
              'error: You must be logged in to the server (the server has asked for the client to provide credentials)\n',
          }
        : undefined,
  );

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(1);
  expect(runner.calls).toHaveLength(2);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-job: kubectl could not create the ConfigMap (exit 1): error: You must be logged in to the server (the server has asked for the client to provide credentials)\n',
    ],
  ]);
});

test('it exits 1, removes the ConfigMap, and reads no Job when kubectl cannot create the Job', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    jobRefusal:
      'Error from server (Forbidden): error when creating "STDIN": jobs.batch is forbidden: exceeded quota: nixie-jobs\n',
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-job: kubectl could not create the Job (exit 1): Error from server (Forbidden): error when creating "STDIN": jobs.batch is forbidden: exceeded quota: nixie-jobs\n',
    ],
  ]);

  expect(kubectl.configMaps).toBeEmpty();

  expect(runner.calls.map((call) => call.argv[1])).toStrictEqual([
    'delete',
    'create',
    'create',
    'delete',
  ]);

  expect(clock.delays).toStrictEqual([]);
});

test('it exits 2 with no kubectl call when the payload names no Job', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();
  const runner = buildStubRunner();

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(2);
  expect(runner.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-job: NIXIE_SANDBOX_IMAGES: ✖ Invalid input: expected string, received undefined\n  → at job\n',
    ],
  ]);
});

test('it exits 2 with no kubectl call when stdin holds no kubeconfig', async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();
  const runner = buildStubRunner();

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: '',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect(exitCode).toBe(2);
  expect(runner.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-job: the kubeconfig comes on stdin, which is empty\n'],
  ]);
});

test("it prints what the follow streamed before it broke off when the Job's pod is gone too", async () => {
  const ctx = await setupTest();

  const clock = createFakeClock();

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[], [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }]],
    readyFromGet: 0,
    followedLog: {
      stdout:
        'held nixie-fetch-77aa88bb99cc\nadding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
      breakError: 'error: http2: client connection lost\n',
    },
    logs: '',
    isPodGone: true,
  });

  const runner = buildStubRunner(kubectl.handler);

  const exitCodeJob = runSandboxImageJob({
    env: {
      NIXIE_SANDBOX_IMAGES: JSON.stringify({
        namespace: 'nixie',
        configMap: 'nixie-sandbox-images',
        scriptKey: 'add-sandbox-images.js',
        job: '{"kind":"Job"}',
      }),
    },
    kubeconfig: 'apiVersion: v1\n',
    run: runner.run,
    readScript: () => Promise.resolve(''),
    tempRoot: ctx.tempRoot,
    clock,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  let exitCodeSettled = false;

  const exitCodeWatch = (async () => {
    try {
      await exitCodeJob;
    } catch {
      // the await of the job below throws it
    }

    exitCodeSettled = true;
  })();

  await runClockUntil(clock, () => exitCodeSettled, { maxMs: 1_000_000 });
  await exitCodeWatch;

  const exitCode = await exitCodeJob;

  expect({ exitCode, printedErr: ctx.printErr.mock.calls }).toStrictEqual({
    exitCode: 1,
    printedErr: [
      [
        'held nixie-fetch-77aa88bb99cc\nadding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\nerror: timed out waiting for the condition\n',
      ],
      [
        "run-sandbox-image-job: job.batch/nixie-sandbox-images-x7k2p failed (DeadlineExceeded), so nixie's sandbox images are not all in impd and nixie does not roll\n",
      ],
    ],
  });
});
