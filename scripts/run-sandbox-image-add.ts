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
  const secretsFile = options.env['NIXIE_SECRETS_FILE'];
  const tokenPath = options.env['NIXIE_IMPD_TOKEN_PATH'];
  const expected = options.env['NIXIE_EXPECTED_SANDBOX_IMAGES'];

  if (tokenPath !== undefined || expected !== undefined) {
    if (
      impdURL === undefined ||
      impdURL === '' ||
      tokenPath === undefined ||
      tokenPath === '' ||
      expected === undefined ||
      expected === '' ||
      secretsFile !== undefined
    ) {
      options.printErr('run-sandbox-image-add: invalid v2 sandbox Job environment\n');

      return 2;
    }

    const token = await toSettledResult(Bun.file(tokenPath).text());

    if (token.status === 'rejected' || token.value.trim() === '') {
      options.printErr('run-sandbox-image-add: cannot read the mounted impd token\n');

      return 1;
    }

    return registerImages(options, impdURL, token.value.trim(), expected);
  }

  if (impdURL === undefined || secretsFile === undefined) {
    options.printErr('run-sandbox-image-add: IMPD_URL and NIXIE_SECRETS_FILE must be set\n');

    return 2;
  }

  const token = await readImpdToken(options, secretsFile);

  return token === undefined ? 1 : registerImages(options, impdURL, token);
}

async function registerImages(
  options: Readonly<SandboxImageAddOptions>,
  impdURL: string,
  token: string,
  expected?: string,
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
    const message =
      expected === undefined
        ? plan.conflicts.map((conflict) => `${conflict}\n`).join('')
        : 'run-sandbox-image-add: conflicting v2 image in impd\n';

    options.printErr(message);

    return 1;
  }

  for (const name of plan.held) {
    options.printOut(`held ${name}\n`);
  }

  if (
    expected !== undefined &&
    plan.adds.some((image) => image.name.startsWith('nixie-model-guest-'))
  ) {
    options.printErr('run-sandbox-image-add: pre-stage the pinned Bun model guest in impd first\n');

    return 1;
  }

  const status = await runAdds(options, plan.adds, (image) => client.images.add(image));

  if (status !== 0 || expected === undefined || plan.adds.length === 0) {
    return status;
  }

  const after = await readHeldImages(options, () => client.images.list());

  if (after === undefined || buildImageAddPlan(manifest, after).held.length !== manifest.length) {
    options.printErr('run-sandbox-image-add: impd did not retain all four v2 images\n');

    return 1;
  }

  return 0;
}

async function readManifest(
  options: Readonly<SandboxImageAddOptions>,
  expected?: string,
): Promise<readonly SandboxImage[] | undefined> {
  const result = await options.run(['nixie', 'sandbox-manifest']);

  if (result.exitCode !== 0) {
    const message =
      expected === undefined
        ? `run-sandbox-image-add: nixie sandbox-manifest exited ${result.exitCode}: ${result.stderr.toString()}`
        : 'run-sandbox-image-add: cannot read v2 sandbox manifest\n';

    options.printErr(message);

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
  } catch (error) {
    options.printErr(
      `run-sandbox-image-add: impd did not list its images: ${formatError(options, error)}\n`,
    );

    return undefined;
  }
}

function formatError(options: Readonly<SandboxImageAddOptions>, error: unknown): string {
  if (options.env['NIXIE_IMPD_TOKEN_PATH'] !== undefined) {
    return 'v2 impd request failed';
  }

  return error instanceof Error ? error.message : String(error);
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
    } catch (error) {
      options.printErr(
        `run-sandbox-image-add: impd did not add the image ${image.name} from ${image.ref}: ${formatError(options, error)}\n`,
      );

      return 1;
    }

    options.printOut(`added ${image.name}\n`);
  }

  return 0;
}

async function readImpdToken(
  options: Readonly<SandboxImageAddOptions>,
  secretsFile: string,
): Promise<string | undefined> {
  const result = await options.run(['sops', 'decrypt', '--extract', '["impd_token"]', secretsFile]);

  const token = result.stdout.toString().trim();

  if (result.exitCode !== 0 || token === '') {
    options.printErr(
      `run-sandbox-image-add: sops could not read impd_token (exit ${result.exitCode}): ${result.stderr.toString()}`,
    );

    return undefined;
  }

  return token;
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
