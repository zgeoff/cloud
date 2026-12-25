import { createHash } from 'node:crypto';
import { secret } from '@pulumi/pulumi';
import { z } from 'zod';
import { stickybeakMachineSecrets } from '../shared/stickybeak-machine-secrets.ts';
import { isRSAPrivateKey } from './is-rsa-private-key.ts';
import { parseStackObject } from './parse-stack-object.ts';
import { requireGeoffCloudHostname } from './require-geoff-cloud-hostname.ts';
import { requireListedTailnetHostname } from './require-listed-tailnet-hostname.ts';
import { requirePinnedImage } from './require-pinned-image.ts';
import { requireVariable } from './require-variable.ts';
import type { Environment, StackConfig, StickybeakInputs } from './types.ts';

const need = 'stickybeak needs it while stack config "stickybeak" is set';

const secretNameSchema = z
  .string()
  .refine((name) => Object.hasOwn(stickybeakMachineSecrets, name), {
    error: `names a secret that the server's config doesn't define; it defines ${Object.keys(stickybeakMachineSecrets).join(', ')}`,
  });

const repoSchema = z.strictObject({
  name: z.string().regex(/^[\w.-]+\/[\w.-]+$/u, 'a repo as owner/name'),
  secrets: z.array(secretNameSchema).optional(),
});

// the images and the host name reach their own checks below, which name what each must hold
const stickybeakConfigSchema = z.strictObject({
  image: z.string().optional(),
  machineImage: z.string().optional(),
  hostname: z.string().optional(),
  repos: z
    .array(repoSchema)
    .min(1)
    .superRefine((repos, context) => {
      for (const names of collectRepeatedRepos(repos.map((repo) => repo.name))) {
        context.addIssue({
          code: 'custom',
          message: `lists ${names.join(' and ')}, which GitHub reads as one repo; keep one entry`,
        });
      }
    }),
});

// setting stack config "stickybeak" approves the deploy
export function loadStickybeakInputs(
  stackConfig: Pick<StackConfig, 'getObject'>,
  env: Environment,
): { readonly stickybeak?: StickybeakInputs } {
  const raw = stackConfig.getObject('stickybeak');

  if (raw === undefined) {
    return {};
  }

  const config = parseStackObject('stickybeak', raw, stickybeakConfigSchema);

  requirePinnedImage('stickybeak.image', config.image);
  requirePinnedImage('stickybeak.machineImage', config.machineImage);
  requireGeoffCloudHostname('stickybeak.hostname', config.hostname);
  requireListedTailnetHostname('stickybeak.hostname', config.hostname);

  const tokenHashes = requireTokenHashes(env);

  return {
    stickybeak: {
      config: {
        image: config.image,
        machineImage: config.machineImage,
        hostname: config.hostname,
        repos: config.repos,
      },
      secrets: {
        tokenHashes: { owner: secret(tokenHashes.owner), agents: secret(tokenHashes.agents) },
        githubApp: {
          clientID: secret(requireVariable(env, 'STICKYBEAK_GITHUB_APP_CLIENT_ID', need).trim()),
          privateKey: secret(requireAppKey(env)),
          webhookSecret: secret(
            requireVariable(env, 'STICKYBEAK_GITHUB_WEBHOOK_SECRET', need).trim(),
          ),
        },
        impdToken: secret(requireVariable(env, 'STICKYBEAK_IMPD_TOKEN', need).trim()),
      },
    },
  };
}

// The server refuses to start on a repeat, which would take down the only pod. GitHub ignores
// letter case, so the check does too.
function collectRepeatedRepos(repos: readonly string[]): string[][] {
  const groups = Map.groupBy(repos, (repo) => repo.toLowerCase());

  return [...groups.values()].filter((names) => names.length > 1);
}

interface TokenHashes {
  readonly owner: string;
  readonly agents: string;
}

// trimmed as impd trims the agents' token that its broker sends, so the hash matches that value
function requireTokenHashes(env: Environment): TokenHashes {
  const owner = requireVariable(env, 'STICKYBEAK_OWNER_TOKEN', need).trim();
  const agents = requireVariable(env, 'STICKYBEAK_AGENT_TOKEN', need).trim();

  if (owner === agents) {
    throw new Error(
      'STICKYBEAK_OWNER_TOKEN and STICKYBEAK_AGENT_TOKEN must each hold a token of its own',
    );
  }

  return { owner: deriveTokenHash(owner), agents: deriveTokenHash(agents) };
}

function deriveTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// the server signs a JWT with the key at each call, so a key of the wrong shape fails every one; the
// error names the variable and never its value
function requireAppKey(env: Environment): string {
  const key = requireVariable(env, 'STICKYBEAK_GITHUB_APP_PRIVATE_KEY', need);

  if (!isRSAPrivateKey(key)) {
    throw new Error(
      "STICKYBEAK_GITHUB_APP_PRIVATE_KEY must be the App's RSA private key, in PEM form",
    );
  }

  return key;
}
