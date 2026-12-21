import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nixieSandboxImagesPayloadSchema } from '@zgeoff/cloud-topology';
import type { NixieSandboxImagesPayload } from '@zgeoff/cloud-topology';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import { z } from 'zod';
import { readSandboxImageScript } from './read-sandbox-image-script.ts';
import { runProcess } from './run-process.ts';
import type { RunOptions, Runner } from './run-process.ts';

export interface SandboxImageJobOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly kubeconfig: string;
  readonly run: Runner;
  readonly readScript: () => Promise<string>;
  readonly tempRoot: string;
  readonly clock: Pick<Clock, 'sleep'>;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const pollMs = 5000;

// the API server can refuse one read in a rollout of its own; this many in a row end the wait
const failedReadLimit = 3;

// the time past the Job's deadline that the follow waits for Kubernetes to stop the pod
const followMarginSeconds = 60;

type Kubectl = (
  args: readonly string[],
  stdin?: string,
  runOptions?: Pick<RunOptions, 'timeoutMs' | 'signal'>,
) => Promise<{ readonly exitCode: number; readonly stdout: Buffer; readonly stderr: Buffer }>;

export async function runSandboxImageJob(
  options: Readonly<SandboxImageJobOptions>,
): Promise<number> {
  const payload = parsePayload(options.env['NIXIE_SANDBOX_IMAGES']);

  if (!payload.ok) {
    options.printErr(`run-sandbox-image-job: ${payload.error}\n`);

    return 2;
  }

  if (options.kubeconfig.trim() === '') {
    options.printErr('run-sandbox-image-job: the kubeconfig comes on stdin, which is empty\n');

    return 2;
  }

  const directory = await mkdtemp(join(options.tempRoot, 'nixie-sandbox-images-'));

  try {
    const kubeconfigPath = join(directory, 'kubeconfig');

    await writeFile(kubeconfigPath, options.kubeconfig, { mode: 0o600 });

    const kubectl: Kubectl = (args, stdin, runOptions) =>
      options.run(['kubectl', ...args], {
        ...runOptions,
        env: { ...options.env, KUBECONFIG: kubeconfigPath },
        ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin) }),
      });

    return await runJob(options, payload.value, kubectl);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function parsePayload(
  text: string | undefined,
):
  | { readonly ok: true; readonly value: NixieSandboxImagesPayload }
  | { readonly ok: false; readonly error: string } {
  if (text === undefined) {
    return { ok: false, error: 'NIXIE_SANDBOX_IMAGES must hold the payload that infra builds' };
  }

  const result = nixieSandboxImagesPayloadSchema.safeParse(parseJSON(text));

  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: `NIXIE_SANDBOX_IMAGES: ${z.prettifyError(result.error)}` };
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function runJob(
  options: Readonly<SandboxImageJobOptions>,
  payload: NixieSandboxImagesPayload,
  kubectl: Kubectl,
): Promise<number> {
  const namespaceArgs = ['--namespace', payload.namespace];

  const configMap = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: payload.configMap, namespace: payload.namespace },
    data: { [payload.scriptKey]: await options.readScript() },
  };

  // a run that stopped early leaves its ConfigMap, and create refuses a name that exists
  const steps: readonly (readonly [string, readonly string[], string | undefined])[] = [
    [
      'remove the last ConfigMap',
      ['delete', 'configmap', payload.configMap, ...namespaceArgs, '--ignore-not-found'],
      undefined,
    ],
    ['create the ConfigMap', ['create', '--filename', '-'], JSON.stringify(configMap)],
  ];

  for (const [what, args, stdin] of steps) {
    const result = await kubectl(args, stdin);

    if (result.exitCode !== 0) {
      options.printErr(
        `run-sandbox-image-job: kubectl could not ${what} (exit ${result.exitCode}): ${result.stderr.toString()}`,
      );

      return 1;
    }
  }

  const exitCode = await runCreatedJob(options, payload, kubectl);

  const removed = await kubectl([
    'delete',
    'configmap',
    payload.configMap,
    ...namespaceArgs,
    '--ignore-not-found',
  ]);

  // the next run removes a ConfigMap that this one leaves, so a failed removal changes no outcome
  if (removed.exitCode !== 0) {
    options.printErr(
      `run-sandbox-image-job: kubectl could not remove the ConfigMap ${payload.configMap} (exit ${removed.exitCode}), so the next run removes it: ${removed.stderr.toString()}`,
    );
  }

  return exitCode;
}

async function runCreatedJob(
  options: Readonly<SandboxImageJobOptions>,
  payload: NixieSandboxImagesPayload,
  kubectl: Kubectl,
): Promise<number> {
  const namespaceArgs = ['--namespace', payload.namespace];

  const created = await kubectl(['create', '--filename', '-', '--output', 'name'], payload.job);

  const name = created.stdout.toString().trim();

  if (created.exitCode !== 0 || name === '') {
    options.printErr(
      `run-sandbox-image-job: kubectl could not create the Job (exit ${created.exitCode}): ${created.stderr.toString()}`,
    );

    return 1;
  }

  options.printOut(`run-sandbox-image-job: started ${name}\n`);

  const outcome = await waitForJob(options, (args, runOptions) =>
    kubectl([...args, name, ...namespaceArgs], undefined, runOptions),
  );

  const logText = await readJobLog(outcome.followedLog, () =>
    kubectl(['logs', name, ...namespaceArgs]),
  );

  if (outcome.isComplete) {
    options.printOut(logText);
    options.printOut(`run-sandbox-image-job: ${name} added nixie's sandbox images\n`);

    return 0;
  }

  options.printErr(logText);

  options.printErr(
    `run-sandbox-image-job: ${name} ${outcome.text}, so nixie's sandbox images are not all in impd and nixie does not roll\n`,
  );

  return 1;
}

interface JobOutcome {
  readonly isComplete: boolean;
  readonly text: string;
}

type KubectlResult = Awaited<ReturnType<Kubectl>>;

interface WaitedJob extends JobOutcome {
  readonly followedLog: Promise<KubectlResult> | undefined;
}

// The wait has no deadline of its own: the Job's deadline ends it, and the release job's timeout
// ends a wait whose Job never finishes. Kubernetes deletes the pod and its log when the Job's
// deadline passes, so the wait follows the log from the first read that finds the pod running.
async function waitForJob(
  options: Readonly<SandboxImageJobOptions>,
  readJob: (
    args: readonly string[],
    runOptions?: Pick<RunOptions, 'timeoutMs' | 'signal'>,
  ) => ReturnType<Kubectl>,
): Promise<WaitedJob> {
  let failedReads = 0;
  let followedLog: Promise<KubectlResult> | undefined;

  const stopFollow = new AbortController();

  for (;;) {
    const result = await readJob(['get', '--output', 'json']);

    if (result.exitCode === 0) {
      failedReads = 0;

      const status = parseJobStatus(result.stdout.toString());

      // the runner's default timeout is shorter than the Job's deadline, so the follow outlasts the deadline
      if (status.isRunning && followedLog === undefined) {
        followedLog = readJob(['logs', '--follow'], {
          signal: stopFollow.signal,
          ...(status.deadlineSeconds === undefined
            ? {}
            : { timeoutMs: (status.deadlineSeconds + followMarginSeconds) * 1000 }),
        });
      }

      if (status.outcome !== undefined) {
        return { ...status.outcome, followedLog };
      }
    } else {
      const failure = `could not be read (exit ${String(result.exitCode)}): ${result.stderr.toString().trim()}`;

      failedReads += 1;

      options.printErr(`run-sandbox-image-job: the Job ${failure}\n`);

      if (failedReads === failedReadLimit) {
        stopFollow.abort();

        return { isComplete: false, text: failure, followedLog };
      }
    }

    await options.clock.sleep(pollMs);
  }
}

const conditionSchema = z.looseObject({
  type: z.string(),
  status: z.string(),
  reason: z.string().optional(),
});

const jobStatusSchema = z.looseObject({
  spec: z.looseObject({ activeDeadlineSeconds: z.number().optional() }).optional(),
  status: z
    .looseObject({
      conditions: z.array(conditionSchema).optional(),

      // the Job's pods whose containers run, as its pod has no readiness probe
      ready: z.number().optional(),
    })
    .optional(),
});

interface JobStatus {
  readonly isRunning: boolean;
  readonly deadlineSeconds: number | undefined;
  readonly outcome: JobOutcome | undefined;
}

function parseJobStatus(text: string): JobStatus {
  const result = jobStatusSchema.safeParse(parseJSON(text));
  const status = result.success ? result.data.status : undefined;
  const deadlineSeconds = result.success ? result.data.spec?.activeDeadlineSeconds : undefined;

  const finished = (status?.conditions ?? []).find(
    (condition) => condition.status === 'True' && ['Complete', 'Failed'].includes(condition.type),
  );

  const isRunning = (status?.ready ?? 0) > 0;

  if (finished === undefined) {
    return { isRunning, deadlineSeconds, outcome: undefined };
  }

  return {
    isRunning,
    deadlineSeconds,
    outcome:
      finished.type === 'Complete'
        ? { isComplete: true, text: 'completed' }
        : { isComplete: false, text: `failed (${finished.reason ?? 'no reason'})` },
  };
}

// A Job that finished before any read found its pod running has no followed log, but its pod
// keeps the log; a followed log that broke off falls back to the pod's log too.
async function readJobLog(
  followedLog: Promise<KubectlResult> | undefined,
  readLog: () => Promise<KubectlResult>,
): Promise<string> {
  const followed = await followedLog;

  if (followed !== undefined && followed.exitCode === 0) {
    return followed.stdout.toString();
  }

  const logs = await readLog();

  if (logs.exitCode === 0) {
    return logs.stdout.toString();
  }

  // with the pod gone, the lines the follow streamed before it broke off are all that is left
  return `${followed?.stdout.toString() ?? ''}${logs.stderr.toString()}`;
}

if (import.meta.main) {
  process.exitCode = await runSandboxImageJob({
    env: process.env,
    kubeconfig: await Bun.stdin.text(),
    run: runProcess,
    readScript: readSandboxImageScript,
    tempRoot: tmpdir(),
    clock: systemClock,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
