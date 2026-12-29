// Backs nixie up before its image changes, from the nixie-store-backup CronJob, and exits 1 when no
// backup was uploaded. Pulumi runs it as a resource that every nixie resource waits for, with the
// admin kubeconfig on stdin. See docs/runbooks/nixie.md.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { pickNixieUpdateBackup } from './pick-nixie-update-backup.ts';
import { runProcess } from './run-process.ts';
import type { RunResult, Runner } from './run-process.ts';

export interface NixieUpdateBackupOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly kubeconfig: string;
  readonly run: Runner;
  readonly tempRoot: string;
  readonly clock: Clock;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const cronJob = 'nixie-store-backup';

// set with the suspension, so a later run knows to lift one that an interrupted run left
const suspensionMark = 'geoff.cloud/suspended-for-update';
const pollMs = 5000;

// a backup takes about 90 seconds, and the CronJob tries it up to three times
const jobDeadlineMs = 15 * 60_000;

// the API server can refuse one read in a rollout of its own; this many in a row end the wait
const failedReadLimit = 3;

type Kubectl = (args: readonly string[]) => Promise<RunResult>;

export async function runNixieUpdateBackup(
  options: Readonly<NixieUpdateBackupOptions>,
): Promise<number> {
  const targetImage = options.env['NIXIE_UPDATE_IMAGE'] ?? '';

  if (targetImage === '' || options.kubeconfig.trim() === '') {
    options.printErr(
      'run-nixie-update-backup: set NIXIE_UPDATE_IMAGE, and send the kubeconfig on stdin\n',
    );

    return 2;
  }

  const directory = await mkdtemp(join(options.tempRoot, 'nixie-update-backup-'));

  try {
    const kubeconfigPath = join(directory, 'kubeconfig');

    await writeFile(kubeconfigPath, options.kubeconfig, { mode: 0o600 });

    const kubectl: Kubectl = (args) =>
      options.run(['kubectl', '--namespace', 'nixie', ...args], {
        env: { ...options.env, KUBECONFIG: kubeconfigPath },
      });

    const failure = await backUpBeforeUpdate(options, targetImage, kubectl);

    if (failure === undefined) {
      return 0;
    }

    options.printErr(
      `run-nixie-update-backup: ${failure}. nixie has not been updated to ${targetImage}. To retry, rerun the failed jobs of the Main run, or run bun run ops:up again after a manual apply. If nixie is down, follow "Update a nixie that is down" in docs/runbooks/nixie.md.\n`,
    );

    return 1;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// each step returns the reason it failed, or undefined
async function backUpBeforeUpdate(
  options: Readonly<NixieUpdateBackupOptions>,
  targetImage: string,
  kubectl: Kubectl,
): Promise<string | undefined> {
  const read = await kubectl(['get', 'statefulset', 'nixie', '--ignore-not-found', '-o', 'json']);

  if (read.exitCode !== 0) {
    return `kubectl could not read nixie's StatefulSet: ${read.stderr.toString().trim()}`;
  }

  const liveImage = findLiveImage(read.stdout.toString());

  if (liveImage instanceof Error) {
    return liveImage.message;
  }

  const backup = pickNixieUpdateBackup({
    liveImage,
    targetImage,
    updateWithoutBackup: options.env['NIXIE_UPDATE_WITHOUT_BACKUP'] ?? '',
  });

  const skipReason = match(backup)
    .with('first-install', () => 'this is a first install')
    .with('unchanged', () => "nixie's image does not change")
    .with('waived', () => 'stack config "nixie.updateWithoutBackup" names this release')
    .with('needed', () => null)
    .exhaustive();

  if (skipReason === null) {
    return runBackupAlone(options, kubectl);
  }

  options.printOut(`run-nixie-update-backup: no backup, because ${skipReason}\n`);

  return resumeInterrupted(kubectl);
}

const containerSchema = z.looseObject({ name: z.string(), image: z.string() });
const podSpecSchema = z.looseObject({ containers: z.array(containerSchema) });
const templateSchema = z.looseObject({ spec: podSpecSchema });
const specSchema = z.looseObject({ template: templateSchema });
const statefulSetSchema = z.looseObject({ spec: specSchema });

// kubectl get --ignore-not-found prints nothing for a missing object
function findLiveImage(text: string): string | undefined | Error {
  if (text.trim() === '') {
    return undefined;
  }

  const result = statefulSetSchema.safeParse(parseJSON(text));

  const image = result.success
    ? result.data.spec.template.spec.containers.find((container) => container.name === 'nixie')
        ?.image
    : undefined;

  return image ?? new Error("nixie's StatefulSet names no image for its nixie container");
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const annotationsSchema = z.record(z.string(), z.string());

const cronJobSchema = z.looseObject({
  metadata: z.looseObject({ annotations: annotationsSchema.optional() }),
  spec: z.looseObject({ suspend: z.boolean().optional() }),
});

// Each backup starts by deleting the last one's folder, so the CronJob is suspended until this one
// ends. Its Forbid policy does not count a Job that someone else made from it.
async function runBackupAlone(
  options: Readonly<NixieUpdateBackupOptions>,
  kubectl: Kubectl,
): Promise<string | undefined> {
  const read = await kubectl(['get', 'cronjob', cronJob, '-o', 'json']);

  if (read.exitCode !== 0) {
    return `kubectl could not read the CronJob ${cronJob}: ${read.stderr.toString().trim()}`;
  }

  const parsed = cronJobSchema.safeParse(parseJSON(read.stdout.toString()));

  if (!parsed.success) {
    return `kubectl printed no CronJob for ${cronJob}`;
  }

  // A suspension that someone else set stays. One that an interrupted run left is never lifted
  // first, because a nightly run it held back would start at once, beside this backup.
  const isHeldByOther =
    parsed.data.spec.suspend === true &&
    parsed.data.metadata.annotations?.[suspensionMark] === undefined;

  if (isHeldByOther) {
    return runBackup(options, kubectl);
  }

  const suspended = await patchSuspension(kubectl, true);

  if (suspended !== undefined) {
    return suspended;
  }

  let failure: string | undefined;
  let resumed: string | undefined;

  try {
    failure = await runBackup(options, kubectl);
  } finally {
    resumed = await patchSuspension(kubectl, false);
  }

  return failure ?? resumed;
}

async function runBackup(
  options: Readonly<NixieUpdateBackupOptions>,
  kubectl: Kubectl,
): Promise<string | undefined> {
  const idle = await waitFor(options.clock, async () => {
    const running = await readRunningBackups(kubectl);

    if (running instanceof Error) {
      return running;
    }

    return running.length === 0 ? true : `${running.join(', ')} still runs`;
  });

  if (idle !== undefined) {
    return `an earlier backup did not end: ${idle}`;
  }

  const job = `${cronJob}-update-${String(Math.floor(options.clock.now() / 1000))}`;

  const created = await kubectl(['create', 'job', `--from=cronjob/${cronJob}`, job]);

  if (created.exitCode !== 0) {
    return `kubectl could not create the Job ${job}: ${created.stderr.toString().trim()}`;
  }

  options.printOut(`run-nixie-update-backup: started the Job ${job}\n`);

  let isFailed = false;

  const unfinished = await waitFor(options.clock, async () => {
    const read = await kubectl(['get', 'job', job, '-o', 'json']);

    if (read.exitCode !== 0) {
      return new Error(read.stderr.toString().trim());
    }

    const outcome = findJobOutcome(parseJSON(read.stdout.toString()));

    isFailed = outcome === 'Failed';

    return outcome === undefined ? `the Job ${job} did not finish in time` : true;
  });

  await printLogs(options, kubectl, job);

  if (unfinished !== undefined) {
    // a Job left running would delete or upload the folder under a later backup
    const removed = await kubectl(['delete', 'job', job, '--cascade=foreground', '--wait']);

    const left =
      removed.exitCode === 0
        ? ''
        : `, and kubectl could not delete it: ${removed.stderr.toString().trim()}`;

    return `the backup failed: ${unfinished}${left}`;
  }

  if (isFailed) {
    return `the backup failed: the Job ${job} failed, and its log is above`;
  }

  options.printOut(`run-nixie-update-backup: ${job} uploaded the backup\n`);

  return undefined;
}

// Polls until check returns true. A string is the reason to report if time runs out, and an Error is
// a failed read, which ends the wait only when several come in a row.
async function waitFor(
  clock: Clock,
  check: () => Promise<true | string | Error>,
): Promise<string | undefined> {
  const deadlineMs = clock.now() + jobDeadlineMs;
  let failedReads = 0;

  for (;;) {
    const result = await check();

    if (result === true) {
      return undefined;
    }

    failedReads = result instanceof Error ? failedReads + 1 : 0;

    if (failedReads === failedReadLimit || clock.now() >= deadlineMs) {
      return result instanceof Error ? result.message : result;
    }

    await clock.sleep(pollMs);
  }
}

const conditionSchema = z.looseObject({ type: z.string(), status: z.string() });
const statusSchema = z.looseObject({ conditions: z.array(conditionSchema).optional() });

const jobSchema = z.looseObject({
  metadata: z.looseObject({ name: z.string() }),
  status: statusSchema.optional(),
});

const jobListSchema = z.looseObject({ items: z.array(jobSchema) });

// the nightly Jobs and the ones made by hand, which all start with the CronJob's name
async function readRunningBackups(kubectl: Kubectl): Promise<readonly string[] | Error> {
  const read = await kubectl(['get', 'jobs', '-o', 'json']);

  if (read.exitCode !== 0) {
    return new Error(read.stderr.toString().trim());
  }

  const list = jobListSchema.safeParse(parseJSON(read.stdout.toString()));

  if (!list.success) {
    return new Error('kubectl printed no list of Jobs');
  }

  return list.data.items
    .filter((job) => job.metadata.name.startsWith(`${cronJob}-`))
    .filter((job) => findJobOutcome(job) === undefined)
    .map((job) => job.metadata.name);
}

function findJobOutcome(job: unknown): 'Complete' | 'Failed' | undefined {
  const result = jobSchema.safeParse(job);
  const conditions = result.success ? (result.data.status?.conditions ?? []) : [];
  const finished = conditions.filter((condition) => condition.status === 'True');

  if (finished.some((condition) => condition.type === 'Failed')) {
    return 'Failed';
  }

  return finished.some((condition) => condition.type === 'Complete') ? 'Complete' : undefined;
}

// The release job masks the repository's URL and credentials in its output.
async function printLogs(
  options: Readonly<NixieUpdateBackupOptions>,
  kubectl: Kubectl,
  job: string,
): Promise<void> {
  for (const container of ['copy', 'upload']) {
    const logs = await kubectl(['logs', `job/${job}`, '--container', container]);

    options.printOut(`${logs.stdout.toString()}${logs.stderr.toString()}`);
  }
}

async function patchSuspension(kubectl: Kubectl, suspend: boolean): Promise<string | undefined> {
  const patch = {
    metadata: { annotations: { [suspensionMark]: suspend ? 'true' : null } },
    spec: { suspend },
  };

  const result = await kubectl([
    'patch',
    'cronjob',
    cronJob,
    '--type=merge',
    '--patch',
    JSON.stringify(patch),
  ]);

  return result.exitCode === 0
    ? undefined
    : `kubectl could not set suspend to ${String(suspend)} on the CronJob ${cronJob}: ${result.stderr.toString().trim()}`;
}

// an interrupted run leaves the CronJob suspended, with the mark that says so
async function resumeInterrupted(kubectl: Kubectl): Promise<string | undefined> {
  const read = await kubectl(['get', 'cronjob', cronJob, '--ignore-not-found', '-o', 'json']);

  if (read.exitCode !== 0) {
    return `kubectl could not read the CronJob ${cronJob}: ${read.stderr.toString().trim()}`;
  }

  const parsed = cronJobSchema.safeParse(parseJSON(read.stdout.toString()));

  const isMarked =
    parsed.success && parsed.data.metadata.annotations?.[suspensionMark] !== undefined;

  return isMarked ? patchSuspension(kubectl, false) : undefined;
}

if (import.meta.main) {
  process.exitCode = await runNixieUpdateBackup({
    env: process.env,
    kubeconfig: await Bun.stdin.text(),
    run: runProcess,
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
