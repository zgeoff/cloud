import { z } from 'zod';
import type { Runner } from '../run-process.ts';
import { runProcess } from '../run-process.ts';
import { appliedImagesEnvironment } from './constants.ts';
import { parseImageRefs } from './parse-image-refs.ts';

export interface RunRecordAppliedImagesOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly printErr: (text: string) => void;
}

const requiredNames = ['GITHUB_REPOSITORY', 'REVISION'] as const;
const deploymentSchema = z.object({ id: z.number() });

// Records the apply as a deployment of the revision, with the images it shipped as its payload and
// a success status, for the next deploy's baseline. It fails when an image lacks a reference.
export async function runRecordAppliedImages(
  options: Readonly<RunRecordAppliedImagesOptions>,
): Promise<number> {
  const env = options.env;
  const missing = requiredNames.find((name) => (env[name] ?? '') === '');

  if (missing !== undefined) {
    options.printErr(`run-record-applied-images: set ${missing}, as the workflow sets it\n`);

    return 2;
  }

  const images = parseImageRefs(env);

  if (images instanceof Error) {
    options.printErr(`${images.message}\n`);

    return 1;
  }

  const base = `repos/${env['GITHUB_REPOSITORY'] ?? ''}/deployments`;

  const created = await options.run(['gh', 'api', '--method', 'POST', base, '--input', '-'], {
    stdin: Buffer.from(
      JSON.stringify({
        ref: env['REVISION'],
        environment: appliedImagesEnvironment,
        description: 'the images the prod apply shipped',
        auto_merge: false,
        required_contexts: [],
        payload: { images },
      }),
    ),
  });

  const id =
    created.exitCode === 0
      ? deploymentSchema.safeParse(JSON.parse(created.stdout.toString()))
      : undefined;

  if (id === undefined || !id.success) {
    options.printErr(`run-record-applied-images: ${created.stderr.toString().trim()}\n`);

    return created.exitCode === 0 ? 1 : created.exitCode;
  }

  const status = await options.run([
    'gh',
    'api',
    '--method',
    'POST',
    `${base}/${String(id.data.id)}/statuses`,
    '-f',
    'state=success',
  ]);

  if (status.exitCode !== 0) {
    options.printErr(`run-record-applied-images: ${status.stderr.toString().trim()}\n`);
  }

  return status.exitCode;
}

if (import.meta.main) {
  process.exitCode = await runRecordAppliedImages({
    env: process.env,
    run: runProcess,
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
