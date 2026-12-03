import { createHash } from 'node:crypto';
import { z } from 'zod';

const profileSchema = z.object({ base_url: z.url(), auth_header: z.string().optional() });
const profilesSchema = z.record(z.string(), profileSchema);
const nixieConfigSchema = z.object({ models: z.object({ profiles: profilesSchema }) });

// The name in impd of each model secret that nixie's config.yaml needs, one per profile. nixie
// derives each name from the profile's ID, its auth header and its base URL's host
// (docs/runbooks/nixie.md), so the name stays the same when the credential changes.
export function collectNixieModelSecretNames(configText: string): string[] {
  const config = nixieConfigSchema.parse(Bun.YAML.parse(configText));

  return Object.entries(config.models.profiles).map(([id, profile]) => {
    const host = new URL(profile.base_url).hostname;

    const digest = createHash('sha256')
      .update(`${id}\n${profile.auth_header ?? 'bearer'}\n${host}`)
      .digest('hex');

    return `nixie-model-${digest.slice(0, 19)}`;
  });
}
