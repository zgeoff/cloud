import { z } from 'zod';
import { modelGuestImage } from './model-guest-image.ts';

export interface SandboxImage {
  readonly name: string;
  readonly ref: string;
  readonly digest: string;
}

export type SandboxManifest =
  | { readonly ok: true; readonly images: readonly SandboxImage[] }
  | { readonly ok: false; readonly error: string };

// the output of `nixie sandbox-manifest`, checked against the images that the release pins
export function parseNixieSandboxManifest(text: string, expected: string): SandboxManifest {
  const json = parseJSON(text);

  if (json === undefined) {
    return { ok: false, error: 'nixie printed a sandbox manifest that is not JSON' };
  }

  return parsePinnedManifest(json, expected);
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const sandboxManifest = z.strictObject({
  model: modelGuestImage,
  code: z.string().regex(/^ghcr\.io\/zgeoff\/nixie-code@sha256:[a-f0-9]{64}$/u),
  computer: z.string().regex(/^ghcr\.io\/zgeoff\/nixie-computer@sha256:[a-f0-9]{64}$/u),
  draw: z.string().regex(/^ghcr\.io\/zgeoff\/nixie-render@sha256:[a-f0-9]{64}$/u),
});

const names = {
  model: 'nixie-model-guest',
  code: 'nixie-code',
  computer: 'nixie-computer',
  draw: 'nixie-render',
};

// The service image embeds digest-only references. The release adds its version tag to the
// three images it builds. Keep the Bun tag because it is part of the model guest's own pin.
function parsePinnedManifest(json: unknown, expected: string): SandboxManifest {
  const manifest = sandboxManifest.safeParse(json);

  const pins = z
    .strictObject({
      model: modelGuestImage,
      code: z.string(),
      computer: z.string(),
      draw: z.string(),
    })
    .safeParse(parseJSON(expected));

  if (!manifest.success || !pins.success) {
    return { ok: false, error: 'invalid sandbox manifest or image pins' };
  }

  const images: SandboxImage[] = [];

  for (const key of ['model', 'code', 'computer', 'draw'] as const) {
    const ref = manifest.data[key];
    const pin = pins.data[key];
    const wanted = key === 'model' ? pin : pin.replace(/:\d+\.\d+\.\d+@/u, '@');

    if (ref !== wanted) {
      return { ok: false, error: `sandbox image differs from the ${key} pin` };
    }

    const digest = ref.slice(ref.indexOf('@') + 1);

    images.push({ name: `${names[key]}-${digest.slice(7, 19)}`, digest, ref });
  }

  return { ok: true, images };
}
