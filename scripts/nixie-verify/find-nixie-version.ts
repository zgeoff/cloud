import { z } from 'zod';
import { modelGuestImage } from '../model-guest-image.ts';
import { nixieReleaseImages } from '../release/nixie-release-images.ts';

const nixieConfigSchema = z.looseObject({
  phase: z.enum(['offline', 'stopped', 'v2']).optional(),
  image: z.string(),
});

const stackConfigSchema = z.object({
  config: z.object({ 'geoff-cloud:nixie': nixieConfigSchema }),
});

const imagePattern = /^ghcr\.io\/zgeoff\/nixie:(?<version>\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}$/u;

// The release of the nixie image that the stack config pins, such as 0.74.0.
export function findNixieVersion(stackConfigText: string): string | null {
  const parsed = stackConfigSchema.safeParse(Bun.YAML.parse(stackConfigText));

  if (!parsed.success) {
    return null;
  }

  const config = parsed.data.config['geoff-cloud:nixie'];
  const version = imagePattern.exec(config.image)?.groups?.['version'] ?? null;

  if (version === null || config.phase !== 'v2') {
    return version;
  }

  // Only run the release's doctor when all service and sandbox pins describe one rollout.
  const images = nixieReleaseImages.safeParse({
    nixie: config.image,
    backup: config['backupImage'],
    code: config['codeImage'],
    computer: config['computerImage'],
    draw: config['drawImage'],
  });

  if (
    !images.success ||
    'webImage' in config ||
    !modelGuestImage.safeParse(config['modelGuestImage']).success
  ) {
    return null;
  }

  return Object.values(images.data).every((ref) => ref.includes(`:${version}@`)) ? version : null;
}
