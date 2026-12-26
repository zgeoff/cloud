import { z } from 'zod';
import { modelGuestImage } from '../model-guest-image.ts';
import { nixieReleaseImages } from './nixie-release-images.ts';

const imageKeys = ['nixie', 'backup', 'code', 'computer', 'draw'] as const;

interface SelectedRelease {
  // From independent build evidence for this commit, never from the candidate release.json.
  readonly digests: Readonly<Record<(typeof imageKeys)[number], string>>;

  // The base image comes from the pinned service build, outside release.json.
  readonly modelGuestImage: string;
  readonly tag: string;
  readonly commit: string;
}

const migration = z.strictObject({ owner: z.string(), name: z.string() });

const settings = z.strictObject({
  asset: z.literal('config.schema.json'),
  added: z.array(z.string()),
  removed: z.array(z.string()),
});

const release = z.strictObject({
  format: z.literal(2),
  version: z.string().regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u),
  tag: z.string(),
  commit: z.string().regex(/^[a-f0-9]{40}$/u),
  images: nixieReleaseImages,
  since: z.string().nullable(),
  migrations: z.array(migration),
  settings,
});

// Stage a candidate from release.json without changing the active registry or the rollback pins.
export function selectNixieRelease(value: unknown, expected: SelectedRelease) {
  if (!modelGuestImage.safeParse(expected.modelGuestImage).success) {
    return new Error('invalid pinned Bun model guest image');
  }

  const parsed = release.safeParse(value);

  if (!parsed.success) {
    return new Error('invalid nixie format 2 release.json');
  }

  const candidate = parsed.data;
  const version = candidate.version;

  if (
    candidate.tag !== expected.tag ||
    candidate.tag !== `v${version}` ||
    candidate.commit !== expected.commit
  ) {
    return new Error('nixie release does not match the selected tag and commit');
  }

  for (const key of imageKeys) {
    if (!candidate.images[key].endsWith(`:${version}@${expected.digests[key]}`)) {
      return new Error(`nixie ${key} image does not match the selected version and digest`);
    }
  }

  return {
    ...candidate,
    seed: { version, digest: expected.digests.nixie, commit: candidate.commit },
    pins: {
      image: candidate.images.nixie,
      backupImage: candidate.images.backup,
      codeImage: candidate.images.code,
      computerImage: candidate.images.computer,
      drawImage: candidate.images.draw,
      modelGuestImage: expected.modelGuestImage,
    },
    packages: { '@heynixie/contract': version, '@heynixie/pulumi-k8s': version },
  };
}
