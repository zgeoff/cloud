import { createImpClient } from '@impz/client';
import type { ImpClient, ImpClientOptions } from '@impz/client';
import { toSettledResult } from '@zgeoff/std';
import { buildImageAddPlan } from './build-image-add-plan.ts';
import type { HeldImage } from './build-image-add-plan.ts';
import { parseNixieSandboxManifest } from './parse-nixie-sandbox-manifest.ts';
import type { SandboxImage } from './parse-nixie-sandbox-manifest.ts';
import { runProcess } from './run-process.ts';
import type { Runner } from './run-process.ts';

export interface SandboxImageAddOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly createImpClient: (options: Readonly<ImpClientOptions>) => Pick<ImpClient, 'images'>;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export async function runSandboxImageAdd(
  options: Readonly<SandboxImageAddOptions>,
): Promise<number> {
  const impdURL = options.env['IMPD_URL'];
  const tokenPath = options.env['NIXIE_IMPD_TOKEN_PATH'];
  const expected = options.env['NIXIE_EXPECTED_SANDBOX_IMAGES'];

  if (
    impdURL === undefined ||
    impdURL === '' ||
    tokenPath === undefined ||
    tokenPath === '' ||
    expected === undefined ||
    expected === ''
  ) {
    options.printErr('run-sandbox-image-add: invalid sandbox Job environment\n');

    return 2;
  }

  const token = await toSettledResult(Bun.file(tokenPath).text());

  if (token.status === 'rejected' || token.value.trim() === '') {
    options.printErr('run-sandbox-image-add: cannot read the mounted impd token\n');

    return 1;
  }

  return registerImages(options, impdURL, token.value.trim(), expected);
}

async function registerImages(
  options: Readonly<SandboxImageAddOptions>,
  impdURL: string,
  token: string,
  expected: string,
): Promise<number> {
  const manifest = await readManifest(options, expected);

  if (manifest === undefined) {
    return 1;
  }

  const client = options.createImpClient({ url: impdURL, token });

  const heldImages = await readHeldImages(options, () => client.images.list());

  if (heldImages === undefined) {
    return 1;
  }

  const plan = buildImageAddPlan(manifest, heldImages);

  if (plan.conflicts.length > 0) {
    options.printErr('run-sandbox-image-add: conflicting image in impd\n');

    return 1;
  }

  for (const name of plan.held) {
    options.printOut(`held ${name}\n`);
  }

  if (plan.adds.some((image) => image.name.startsWith('nixie-model-guest-'))) {
    options.printErr('run-sandbox-image-add: pre-stage the pinned Bun model guest in impd first\n');

    return 1;
  }

  const status = await runAdds(options, plan.adds, (image) => client.images.add(image));

  if (status !== 0 || plan.adds.length === 0) {
    return status;
  }

  const after = await readHeldImages(options, () => client.images.list());

  if (after === undefined || buildImageAddPlan(manifest, after).held.length !== manifest.length) {
    options.printErr('run-sandbox-image-add: impd did not retain all four images\n');

    return 1;
  }

  return 0;
}

async function readManifest(
  options: Readonly<SandboxImageAddOptions>,
  expected: string,
): Promise<readonly SandboxImage[] | undefined> {
  const result = await options.run(['nixie', 'sandbox-manifest']);

  if (result.exitCode !== 0) {
    options.printErr('run-sandbox-image-add: cannot read the sandbox manifest\n');

    return undefined;
  }

  const manifest = parseNixieSandboxManifest(result.stdout.toString(), expected);

  if (!manifest.ok) {
    options.printErr(`run-sandbox-image-add: ${manifest.error}\n`);

    return undefined;
  }

  return manifest.images;
}

async function readHeldImages(
  options: Readonly<SandboxImageAddOptions>,
  listImages: () => Promise<readonly HeldImage[]>,
): Promise<readonly HeldImage[] | undefined> {
  try {
    return await listImages();
  } catch {
    // impd's error text may hold secrets, so the Job's log never gets it
    options.printErr('run-sandbox-image-add: impd did not list its images: impd request failed\n');

    return undefined;
  }
}

interface ImageAddInput {
  readonly ref: string;
  readonly name: string;
}

async function runAdds(
  options: Readonly<SandboxImageAddOptions>,
  adds: readonly SandboxImage[],
  addImage: (image: ImageAddInput) => Promise<unknown>,
): Promise<number> {
  // impd pulls one image at a time, as nixie's own start does
  for (const image of adds) {
    options.printOut(`adding ${image.name} from ${image.ref}\n`);

    try {
      await addImage({ ref: image.ref, name: image.name });
    } catch {
      options.printErr(
        `run-sandbox-image-add: impd did not add the image ${image.name} from ${image.ref}: impd request failed\n`,
      );

      return 1;
    }

    options.printOut(`added ${image.name}\n`);
  }

  return 0;
}

if (import.meta.main) {
  process.exitCode = await runSandboxImageAdd({
    env: process.env,
    run: runProcess,
    createImpClient,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
