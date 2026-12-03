import { appendFile } from 'node:fs/promises';
import type { Runner } from '../run-process.ts';
import { runProcess } from '../run-process.ts';
import { collectChangedImages } from './collect-changed-images.ts';
import { collectPinnedImages } from './collect-pinned-images.ts';
import { appliedImagesEnvironment, stackImages } from './constants.ts';
import { parseAppliedRecord } from './parse-applied-record.ts';
import { parseImageRefs } from './parse-image-refs.ts';
import { pickAppliedImages } from './pick-applied-images.ts';

export interface RunPlanImageDeployOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly appendText: (path: string, text: string) => Promise<void>;
  readonly printErr: (text: string) => void;
}

const requiredNames = ['GITHUB_REPOSITORY', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY'] as const;

// Fails when the run built no image for a stack image, and writes to GITHUB_OUTPUT `changed`, true
// when a built image is not the one the stack holds, and the reference of each image the stack
// holds. It runs in a checkout with the tags.
export async function runPlanImageDeploy(
  options: Readonly<RunPlanImageDeployOptions>,
): Promise<number> {
  const env = options.env;
  const missing = requiredNames.find((name) => (env[name] ?? '') === '');

  if (missing !== undefined) {
    options.printErr(`run-plan-image-deploy: set ${missing}, as the workflow sets it\n`);

    return 2;
  }

  const built = parseImageRefs(env);

  if (built instanceof Error) {
    options.printErr(`${built.message}\n`);

    return 1;
  }

  const deployed = await options.run(['git', 'rev-parse', '--verify', 'deployed/prod^{commit}']);

  const deployedCommit = deployed.stdout.toString().trim();

  const config = await options.run(['git', 'show', `${deployedCommit}:infra/Pulumi.prod.yaml`]);

  const listing = await options.run([
    'gh',
    'api',
    `repos/${env['GITHUB_REPOSITORY'] ?? ''}/deployments?environment=${appliedImagesEnvironment}&per_page=1`,
  ]);

  const failed = [deployed, config, listing].find((result) => result.exitCode !== 0);

  if (failed !== undefined) {
    options.printErr(`run-plan-image-deploy: ${failed.stderr.toString().trim()}\n`);

    return failed.exitCode;
  }

  const pinned = collectPinnedImages(config.stdout.toString());

  if (pinned instanceof Error) {
    options.printErr(`${pinned.message}\n`);

    return 1;
  }

  const applied = pickAppliedImages({
    deployedCommit,
    record: parseAppliedRecord(listing.stdout.toString()),
    pinnedImages: pinned,
  });

  const changed = collectChangedImages(built, applied);

  await options.appendText(
    env['GITHUB_OUTPUT'] ?? '',
    [
      `changed=${String(changed.length > 0)}`,
      ...stackImages.map((image) => `${image.name}=${applied[image.name] ?? ''}`),
      '',
    ].join('\n'),
  );

  const summary =
    changed.length > 0
      ? `The run built new images for ${changed.join(', ')}, which the apply ships.\n`
      : 'The stack holds every image the run built.\n';

  await options.appendText(env['GITHUB_STEP_SUMMARY'] ?? '', summary);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await runPlanImageDeploy({
    env: process.env,
    run: runProcess,
    appendText: (path, text) => appendFile(path, text),
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
