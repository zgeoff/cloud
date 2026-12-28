import { z } from 'zod';
import { isNewerVersion } from './is-newer-version.ts';
import { parseReleaseVersion } from './parse-release-version.ts';
import { readImageDigestValues } from './read-image-digest-values.ts';
import { readReleaseTags } from './read-release-tags.ts';
import type { ReleaseRead, ReleaseReadResult } from './read-release-values.ts';
import { runChecked } from './run-checked.ts';
import { nixieRelease, selectNixieRelease } from './select-nixie-release.ts';

const repositories = ['nixie', 'nixie-backup', 'nixie-code', 'nixie-computer', 'nixie-render'];

export async function readNixieReleaseValues(
  read: ReleaseRead,
): Promise<ReleaseReadResult | Error> {
  const history = await readHistory(read);

  if (history instanceof Error) {
    return history;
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

  const selected = selectNixieRelease(history.target, {
    tag: `v${read.version}`,
    commit,
    modelGuestImage,
    digests: {
      nixie: digests['nixie'] ?? '',
      backup: digests['nixie-backup'] ?? '',
      code: digests['nixie-code'] ?? '',
      computer: digests['nixie-computer'] ?? '',
      draw: digests['nixie-render'] ?? '',
    },
  });

  if (selected instanceof Error) {
    return selected;
  }

  const [tag, digest] = selected.pins.modelGuestImage.slice('oven/bun:'.length).split('@');

  return {
    values: {
      commit,
      digests: { ...digests, 'oven/bun': digest ?? '' },
      tags: { 'oven/bun': tag ?? '' },
    },
    flags: history.flags,
  };
}

const metadata = z.preprocess(
  (text) => {
    try {
      const value: unknown = JSON.parse(String(text));

      return value;
    } catch {
      return null;
    }
  },
  nixieRelease.extend({ migrations: z.unknown().optional(), since: z.unknown().optional() }),
);

async function readHistory(read: ReleaseRead) {
  const tags = await readReleaseTags(read.run, read.record.repo);

  if (tags instanceof Error) {
    return tags;
  }

  const [from] = read.pinned;
  const low = parseReleaseVersion(from ?? '');
  const high = parseReleaseVersion(read.version);

  if (!low || !high || !tags.includes(`v${from}`)) {
    return new Error(
      `the latest 30 nixie releases do not reach the pinned v${from ?? '?'}, so the releases between go unread`,
    );
  }

  const between = tags
    .filter((tag) => {
      const version = parseReleaseVersion(tag.slice(1));

      return (
        tag.startsWith('v') &&
        version !== undefined &&
        isNewerVersion(version, low) &&
        isNewerVersion(high, version)
      );
    })
    .toSorted((left, right) => left.localeCompare(right, 'en', { numeric: true }));

  let previous = `v${from}`;
  let migrations = false;
  let verified = true;

  for (const tag of between) {
    const history = await readMigrationHistory(read, tag, previous);

    if (history instanceof Error) {
      return history;
    }

    verified &&= history !== 'unknown';
    migrations ||= history === 'migrations';
    previous = tag;
  }

  const tag = `v${read.version}`;

  const asset = await downloadManifest(read, tag);

  if (asset instanceof Error) {
    return asset;
  }

  const parsed = metadata.safeParse(asset);

  if (!parsed.success || parsed.data.tag !== tag || `v${parsed.data.version}` !== tag) {
    return new Error(`invalid nixie release.json for ${tag}`);
  }

  const changes = nixieRelease.shape.migrations.safeParse(parsed.data.migrations);
  const since = nixieRelease.shape.since.safeParse(parsed.data.since);

  verified &&= since.success && since.data === previous && changes.success;
  migrations ||= changes.success && changes.data.length > 0;

  const target = { ...parsed.data, migrations: changes.data ?? [], since: since.data ?? null };
  const flags = migrations ? ['migrations'] : [];

  if (!verified) {
    flags.push('unverified-history');
  }

  return { target, flags };
}

async function readMigrationHistory(read: ReleaseRead, tag: string, previous: string) {
  const asset = await downloadManifest(read, tag);

  if (asset instanceof Error) {
    return [
      'no assets match the file pattern',
      'no assets to download',
      'release not found',
    ].includes(asset.message)
      ? 'unknown'
      : asset;
  }

  const parsed = metadata.safeParse(asset);

  if (!parsed.success || parsed.data.tag !== tag || `v${parsed.data.version}` !== tag) {
    return 'unknown';
  }

  const commit = await runChecked(read.run, [
    'gh',
    'api',
    `repos/${read.record.repo}/commits/${tag}`,
    '--jq',
    '.sha',
  ]);

  if (commit instanceof Error) {
    return commit;
  }

  const changes = nixieRelease.shape.migrations.safeParse(parsed.data.migrations);

  if (parsed.data.commit !== commit.trim() || parsed.data.since !== previous || !changes.success) {
    return 'unknown';
  }

  return changes.data.length > 0 ? 'migrations' : 'clean';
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
