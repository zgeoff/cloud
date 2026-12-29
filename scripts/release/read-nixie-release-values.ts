import { z } from 'zod';
import { readImageDigestValues } from './read-image-digest-values.ts';
import type { ReleaseRead, ReleaseReadResult } from './read-release-values.ts';
import { runChecked } from './run-checked.ts';
import { nixieRelease, selectNixieRelease } from './select-nixie-release.ts';

const repositories = ['nixie', 'nixie-code', 'nixie-computer', 'nixie-render'];

// History only supplies the informational migrations label.
const targetRelease = nixieRelease.extend({
  since: z.unknown().optional(),
  migrations: z.unknown().optional(),
});

export async function readNixieReleaseValues(
  read: ReleaseRead,
): Promise<ReleaseReadResult | Error> {
  const tag = `v${read.version}`;

  const asset = await downloadManifest(read, tag);

  if (asset instanceof Error) {
    return asset;
  }

  let value: unknown;

  try {
    value = JSON.parse(asset);
  } catch {
    return new Error(`invalid nixie release.json for ${tag}`);
  }

  const manifest = targetRelease.safeParse(value);

  if (!manifest.success || manifest.data.tag !== tag || manifest.data.version !== read.version) {
    return new Error(`invalid nixie release.json for ${tag}`);
  }

  const evidence = await readImageDigestValues(read, repositories);

  if (evidence instanceof Error) {
    return evidence;
  }

  const commit = evidence.values.commit ?? '';
  const digests = evidence.values.digests ?? {};

  const dockerfile = await runChecked(read.run, [
    'gh',
    'api',
    `repos/${read.record.repo}/contents/apps/nixie/Dockerfile?ref=${commit}`,
    '-H',
    'Accept: application/vnd.github.raw+json',
  ]);

  if (dockerfile instanceof Error) {
    return dockerfile;
  }

  const models = dockerfile.split('\n').filter((line) => line.startsWith('ENV NIXIE_MODEL_IMAGE='));

  const modelGuestImage =
    models.length === 1 ? (models[0]?.slice('ENV NIXIE_MODEL_IMAGE='.length) ?? '') : '';

  const target = {
    ...manifest.data,
    since: nixieRelease.shape.since.safeParse(manifest.data.since).data ?? null,
    migrations: nixieRelease.shape.migrations.safeParse(manifest.data.migrations).data ?? [],
  };

  const selected = selectNixieRelease(target, {
    tag,
    commit,
    modelGuestImage,
    digests: {
      nixie: digests['nixie'] ?? '',
      code: digests['nixie-code'] ?? '',
      computer: digests['nixie-computer'] ?? '',
      draw: digests['nixie-render'] ?? '',
    },
  });

  if (selected instanceof Error) {
    return selected;
  }

  const [modelTag, digest] = selected.pins.modelGuestImage.slice('oven/bun:'.length).split('@');

  return {
    values: {
      commit,
      digests: { ...digests, 'oven/bun': digest ?? '' },
      tags: { 'oven/bun': modelTag ?? '' },
    },
    flags: selected.migrations.length > 0 ? ['migrations'] : [],
  };
}

function downloadManifest(read: ReleaseRead, tag: string) {
  return runChecked(read.run, [
    'gh',
    'release',
    'download',
    tag,
    '-R',
    read.record.repo,
    '-p',
    'release.json',
    '-O',
    '-',
  ]);
}
