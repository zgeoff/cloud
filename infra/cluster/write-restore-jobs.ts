import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { atcGatewayConfigSchema, pinnedImagePattern } from '../inputs/index.ts';
import { buildATCGatewayBackupPodSpec } from './build-atc-gateway-backup-pod-spec.ts';
import { buildFilesBackupPodSpec } from './build-files-backup-pod-spec.ts';
import { ghcrPullSecretName } from './build-ghcr-pull-secret-args.ts';
import { buildNixieRestorePodSpec } from './build-nixie-restore-pod-spec.ts';
import { buildRestoreJob } from './build-restore-job.ts';
import { toRestorePod } from './to-restore-pod.ts';

export interface WriteRestoreJobsOptions {
  readonly args: readonly string[];
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;

  readonly formatter?: string;
}

const usage = 'usage: write-restore-jobs.ts [--check] [repo root]\n';
const stackFile = join('infra', 'Pulumi.prod.yaml');

// the repo root, where oxfmt and its config live
const repoDir = join(import.meta.dir, '..', '..');
const repoFormatter = join(repoDir, 'node_modules', '.bin', 'oxfmt');

export function writeRestoreJobs(options: Readonly<WriteRestoreJobsOptions>): Promise<number> {
  const parsed = parseArgs(options.args);

  if (parsed === undefined) {
    options.printErr(usage);

    return Promise.resolve(2);
  }

  return applyRestoreJobs(parsed, options);
}

interface RestoreJobsArgs {
  readonly check: boolean;
  readonly root: string;
}

function parseArgs(args: readonly string[]): RestoreJobsArgs | undefined {
  const check = args[0] === '--check';
  const rest = check ? args.slice(1) : args;

  return rest.length > 1 || rest[0]?.startsWith('-') === true
    ? undefined
    : { check, root: rest[0] ?? '.' };
}

async function applyRestoreJobs(
  parsed: RestoreJobsArgs,
  options: Readonly<WriteRestoreJobsOptions>,
): Promise<number> {
  const backupImages = await loadBackupImages(parsed.root);

  if ('error' in backupImages) {
    options.printErr(`write-restore-jobs: ${backupImages.error}\n`);

    return 1;
  }

  const outcomes = await Promise.all(
    buildRestoreJobFiles(backupImages).map((job) =>
      applyRestoreJob({
        root: parsed.root,
        check: parsed.check,
        job,
        formatter: options.formatter ?? repoFormatter,
      }),
    ),
  );

  printOutcomes(outcomes, options);

  return Math.max(0, ...outcomes.map((outcome) => outcome.status));
}

const stackSchema = z.object({
  config: z.object({ 'geoff-cloud:atcGateway': z.unknown(), 'geoff-cloud:nixie': z.unknown() }),
});

// The retained restore manifest belongs to the last v1 release even after the runtime switches.
const nixieRollbackImage =
  'ghcr.io/zgeoff/nixie-backup:0.183.1@sha256:301a9df29f95c6ca427765bd3b23a13d30145458172796d68f6d9e98a21cfcbd';

const nixieBackupSchema = z.object({
  phase: z.enum(['offline', 'stopped', 'v2']).optional(),
  backupImage: z.string().regex(pinnedImagePattern),
});

// the image each restore Job fetches its snapshot with
interface BackupImages {
  readonly gateway: string;
  readonly nixie: string;
  readonly rollbackOnly: boolean;
}

async function loadBackupImages(root: string): Promise<BackupImages | { readonly error: string }> {
  const text = await readFile(join(root, stackFile), 'utf8').catch(() => null);

  if (text === null) {
    return { error: `cannot read ${stackFile}` };
  }

  const stack = stackSchema.safeParse(parseYAML(text));

  if (!stack.success) {
    return { error: `${stackFile} sets no geoff-cloud:atcGateway or no geoff-cloud:nixie` };
  }

  const gateway = atcGatewayConfigSchema.safeParse(stack.data.config['geoff-cloud:atcGateway']);

  if (!gateway.success) {
    return { error: `${stackFile}'s geoff-cloud:atcGateway: ${z.prettifyError(gateway.error)}` };
  }

  const nixie = nixieBackupSchema.safeParse(stack.data.config['geoff-cloud:nixie']);

  return nixie.success
    ? {
        gateway: gateway.data.backupImage,
        rollbackOnly: nixie.data.phase === 'v2',
        nixie: nixie.data.phase === 'v2' ? nixieRollbackImage : nixie.data.backupImage,
      }
    : { error: `${stackFile}'s geoff-cloud:nixie: ${z.prettifyError(nixie.error)}` };
}

function parseYAML(text: string): unknown {
  try {
    const parsed: unknown = Bun.YAML.parse(text);

    return parsed;
  } catch {
    return undefined;
  }
}

interface RestoreJobFile {
  readonly path: string;
  readonly header: string;
  readonly job: unknown;
}

// each name must match the one its backup CronJob's claim, Secret or ConfigMap gets in the cluster
function buildRestoreJobFiles(backupImages: BackupImages): readonly RestoreJobFile[] {
  return [
    {
      path: join('images', 'atc-gateway', 'restore-job.yaml'),
      header: `${renderGeneratedNote('backup pod', 'infra/cluster/build-atc-gateway-backup-pod-spec.ts', 'atcGateway.backupImage')}# One-off restore of the atc gateway's state. Stop the gateway first
# (docs/runbooks/atc-gateway.md), then:
#   ssh root@geoffcloud-ovh k3s kubectl create -f - < images/atc-gateway/restore-job.yaml
# To list the snapshots instead, set args to ['ls']; to restore another snapshot, set SNAPSHOT.
`,
      job: buildRestoreJob({
        name: 'atc-gateway',
        namespace: 'atc',
        pod: toRestorePod(
          buildATCGatewayBackupPodSpec({
            image: backupImages.gateway,
            claim: 'atc-gateway-state',
            envSecret: 'atc-gateway-backup',
            pullSecret: ghcrPullSecretName,
          }),
        ),
      }),
    },
    {
      path: join('deploy', 'nixie', 'restore-job.yaml'),
      header: backupImages.rollbackOnly
        ? `# Generated by \`bun run write:restore-job\` from infra/cluster/build-nixie-restore-pod-spec.ts
# and the retained v1 fetch image in infra/cluster/write-restore-jobs.ts. Never edit by hand.
#
# Rollback only. Reapply the stopped v1 revision first. Confirm the backup Secret points to the
# v1 repositories and the Job mounts the original v1 claim. Never use the v2 repositories.
# Replace NIXIE_IMAGE with the stopped v1 service image. See docs/runbooks/nixie.md.
`
        : `${renderGeneratedNote('restore pod', 'infra/cluster/build-nixie-restore-pod-spec.ts', 'nixie.backupImage')}# One-off restore of nixie's data, from the nixie-backup CronJob's data and key repositories:
# restic restores keys.db from the key repository's one snapshot and nixie.db from the data snapshot
# of the same backup set, and nixie's own restore command replaces nixie's databases with them. Stop
# nixie first and create the Job with nixie's image in place of NIXIE_IMAGE
# (docs/runbooks/nixie.md). To list the snapshots instead, set the fetch container's args to
# ['ls'], and nixie's restore then finds no backup and changes nothing; to restore an older nixie.db,
# set SNAPSHOT to its data snapshot's ID. The claim is data-nixie-0, nixie's own; the restore test
# swaps in its scratch claim, nixie-restore-check. The script, nixie's config and the Secret come
# from the CronJob's fixed-name ConfigMaps and Secret.
`,
      job: buildRestoreJob({
        name: 'nixie',
        namespace: 'nixie',
        pod: buildNixieRestorePodSpec({
          image: backupImages.nixie,
          nixieImage: 'NIXIE_IMAGE',
          claim: 'data-nixie-0',
          scriptConfigMap: 'nixie-backup-script',
          configMap: 'nixie-backup-config',
          envSecret: 'nixie-backup',
          pullSecret: ghcrPullSecretName,
        }),
      }),
    },
    {
      path: join('deploy', 'files', 'restore-job.yaml'),
      header: `${renderGeneratedNote('backup pod', 'infra/cluster/build-files-backup-pod-spec.ts', 'atcGateway.backupImage')}# One-off restore of the files service's volume, from the files-backup CronJob's repository. Stop
# the service first (docs/runbooks/files.md), then:
#   ssh root@geoffcloud-ovh k3s kubectl create -f - < deploy/files/restore-job.yaml
# To list the snapshots instead, set args to ['ls']; to restore another snapshot, set SNAPSHOT. The
# claim is data-files-0, the service's own. The script and the Secret come from the CronJob's
# fixed-name ConfigMap and Secret.
`,
      job: buildRestoreJob({
        name: 'files',
        namespace: 'files',
        pod: toRestorePod(
          buildFilesBackupPodSpec({
            image: backupImages.gateway,
            claim: 'data-files-0',
            scriptConfigMap: 'files-backup-script',
            envSecret: 'files-backup',
            pullSecret: ghcrPullSecretName,
          }),
        ),
      }),
    },
    {
      path: join('deploy', 'boxxy', 'restore-job.yaml'),
      header: `${renderGeneratedNote('backup pod', 'infra/cluster/build-atc-gateway-backup-pod-spec.ts', 'atcGateway.backupImage')}# One-off restore of the boxxy server's store, from the boxxy-backup CronJob's repository, with
# the atc gateway's backup image and its own entrypoint. Stop the server first
# (docs/runbooks/boxxy.md), then:
#   ssh root@geoffcloud-ovh k3s kubectl create -f - < deploy/boxxy/restore-job.yaml
# To list the snapshots instead, set args to ['ls']; to restore another snapshot, set SNAPSHOT. The
# claim is data-boxxy-0, the server's own. The Secret is the CronJob's fixed-name Secret.
`,
      job: buildRestoreJob({
        name: 'boxxy',
        namespace: 'boxxy',
        pod: toRestorePod(
          buildATCGatewayBackupPodSpec({
            image: backupImages.gateway,
            claim: 'data-boxxy-0',
            envSecret: 'boxxy-backup',
            pullSecret: ghcrPullSecretName,
          }),
        ),
      }),
    },
  ];
}

function renderGeneratedNote(
  pod: 'backup pod' | 'restore pod',
  builder: string,
  imageKey: 'atcGateway.backupImage' | 'nixie.backupImage',
): string {
  return `# Generated by \`bun run write:restore-job\` from the ${pod} in
# ${builder} and the stack config's ${imageKey}: never
# edit it by hand. \`bun run check:restore-job\` fails when it differs.
#
`;
}

interface RestoreJobChange {
  readonly root: string;
  readonly check: boolean;
  readonly job: RestoreJobFile;
  readonly formatter: string;
}

interface RestoreJobOutcome {
  readonly status: number;
  readonly line?: string;
}

async function applyRestoreJob(change: RestoreJobChange): Promise<RestoreJobOutcome> {
  const written = await tryRunRestoreJobFormatter(change.job, change.formatter);

  if (typeof written !== 'string') {
    return { status: 1, line: `write-restore-jobs: ${written.error}\n` };
  }

  const current = await readFile(join(change.root, change.job.path), 'utf8').catch(() => null);

  if (current === written) {
    return { status: 0 };
  }

  if (change.check) {
    return {
      status: 1,
      line: `write-restore-jobs: ${change.job.path} differs from its builder's output; run bun run write:restore-job\n`,
    };
  }

  await writeFile(join(change.root, change.job.path), written);

  return { status: 0, line: `write-restore-jobs: wrote ${change.job.path}\n` };
}

async function tryRunRestoreJobFormatter(
  job: RestoreJobFile,
  formatter: string,
): Promise<string | { readonly error: string }> {
  try {
    return await runRestoreJobFormatter(job, formatter);
  } catch (error) {
    return {
      error: `cannot format ${job.path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// the repo's own oxfmt lays the file out, so format:check leaves the written file as it is
async function runRestoreJobFormatter(job: RestoreJobFile, formatterPath: string): Promise<string> {
  const formatter = Bun.spawn([formatterPath, `--stdin-filepath=${job.path}`], {
    cwd: repoDir,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  await formatter.stdin.write(`${job.header}${Bun.YAML.stringify(job.job, null, 2)}\n`);
  await formatter.stdin.end();

  const [text, error, status] = await Promise.all([
    new Response(formatter.stdout).text(),
    new Response(formatter.stderr).text(),
    formatter.exited,
  ]);

  if (status !== 0) {
    throw new Error(`oxfmt exited ${status}: ${error.trim()}`);
  }

  return text;
}

function printOutcomes(
  outcomes: readonly RestoreJobOutcome[],
  options: Readonly<WriteRestoreJobsOptions>,
): void {
  for (const outcome of outcomes) {
    if (outcome.line !== undefined) {
      (outcome.status === 0 ? options.printOut : options.printErr)(outcome.line);
    }
  }
}

if (import.meta.main) {
  process.exitCode = await writeRestoreJobs({
    args: process.argv.slice(2),
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
