import { createPrivateKey } from 'node:crypto';
import { secret } from '@pulumi/pulumi';
import { z } from 'zod';
import { findResticBackup } from './find-restic-backup.ts';
import { parseStackObject } from './parse-stack-object.ts';
import { requireGeoffCloudHostname } from './require-geoff-cloud-hostname.ts';
import { requireGHCRPullCredential } from './require-ghcr-pull-credential.ts';
import { requireListedBoxxyDoorHostname } from './require-listed-boxxy-door-hostname.ts';
import { requireListedTailnetHostname } from './require-listed-tailnet-hostname.ts';
import { requirePinnedImage } from './require-pinned-image.ts';
import { requireVariable } from './require-variable.ts';
import type {
  BackupImage,
  BoxxyBackupInputs,
  BoxxyInputs,
  Environment,
  StackConfig,
} from './types.ts';

const need = 'the boxxy server needs it while stack config "boxxy" is set';

// the server refuses to start on an imp mapped to owner, so the deploy refuses it first
const impCallerSchema = z.strictObject({
  issuer: z.string().min(1),
  id: z.string().min(1),
  caller: z
    .string()
    .min(1)
    .refine(
      (caller) => caller !== 'owner',
      'never names owner: only the owner token and a passkey sign-in act as owner',
    ),
});

// the image and the host name reach their own checks below, which name what each must hold
const boxxyConfigSchema = z.strictObject({
  image: z.string().optional(),
  tailnetHostname: z.string().optional(),
  repos: z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/u, 'a repo as owner/name')).min(1),
  publicDoor: z.strictObject({ hostname: z.string().optional() }).optional(),

  // one entry per imp: a second entry for the same imp would lose to the first, unseen
  impCallers: z
    .array(impCallerSchema)
    .default([])
    .superRefine((imps, ctx) => {
      imps.forEach((imp, index) => {
        if (imps.findIndex((other) => other.issuer === imp.issuer && other.id === imp.id) < index) {
          ctx.addIssue({
            code: 'custom',
            path: [index],
            message: `lists the imp ${imp.issuer}/${imp.id} twice; give each imp one entry`,
          });
        }
      });
    }),
});

// setting stack config "boxxy" approves the deploy; BOXXY_RESTIC_* and BOXXY_R2_* add the backup
export function loadBoxxyInputs(
  stackConfig: Pick<StackConfig, 'getObject'>,
  env: Environment,
  backupImage: BackupImage | undefined,
): { readonly boxxy?: BoxxyInputs } {
  const raw = stackConfig.getObject('boxxy');

  if (raw === undefined) {
    return {};
  }

  const config = parseStackObject('boxxy', raw, boxxyConfigSchema);

  requirePinnedImage('boxxy.image', config.image);
  requireGeoffCloudHostname('boxxy.tailnetHostname', config.tailnetHostname);
  requireListedTailnetHostname('boxxy.tailnetHostname', config.tailnetHostname);

  const publicDoorHostname = config.publicDoor?.hostname;

  if (config.publicDoor !== undefined) {
    requireGeoffCloudHostname('boxxy.publicDoor.hostname', publicDoorHostname);
    requireListedBoxxyDoorHostname('boxxy.publicDoor.hostname', publicDoorHostname);
  }

  const callerTokens = requireCallerTokens(env);
  const pull = requireGHCRPullCredential(env);
  const backup = findBackup(env, backupImage);

  return {
    boxxy: {
      config: {
        image: config.image,
        tailnetHostname: config.tailnetHostname,
        repos: config.repos,
        ...(publicDoorHostname === undefined
          ? {}
          : { publicDoor: { hostname: publicDoorHostname } }),
        impCallers: config.impCallers,
      },
      pullCredential: { username: pull.username, token: secret(pull.token) },
      secrets: {
        callerTokens: {
          owner: secret(callerTokens.owner),
          leadAgent: secret(callerTokens.leadAgent),
          deploy: secret(callerTokens.deploy),
        },
        claudeToken: secret(requireVariable(env, 'BOXXY_CLAUDE_TOKEN', need)),
        githubApp: requireGithubApp(env),

        // the zgeoff-agents App's IDs and key, trimmed as impd trims them; impd's role secrets take
        // the client ID and key, and the server also needs the installation it mints from
        readApp: {
          clientID: secret(requireVariable(env, 'ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID', need).trim()),
          installationID: secret(
            requireVariable(env, 'ZGEOFF_AGENTS_GITHUB_APP_INSTALLATION_ID', need).trim(),
          ),
          privateKey: secret(
            requireVariable(env, 'ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY', need).trim(),
          ),
        },
        atcToken: secret(requireVariable(env, 'BOXXY_ATC_TOKEN', need)),
        pepysToken: secret(requireVariable(env, 'PEPYS_BOXXY_TOKEN', need)),
        noslopApp: {
          appID: secret(requireVariable(env, 'NOSLOP_GITHUB_APP_ID', need)),
          privateKey: secret(requireVariable(env, 'NOSLOP_GITHUB_APP_PRIVATE_KEY', need)),
          installationID: secret(requireVariable(env, 'NOSLOP_GITHUB_APP_INSTALLATION_ID', need)),
        },
      },
      ...(backup === undefined ? {} : { backup }),
    },
  };
}

interface CallerTokens {
  readonly owner: string;
  readonly leadAgent: string;
  readonly deploy: string;
}

// The server refuses to start when two callers share a token, which leaves the StatefulSet with no
// pod, so the deploy refuses it first, naming the variables and never a value.
function requireCallerTokens(env: Environment): CallerTokens {
  const tokens = {
    owner: requireVariable(env, 'BOXXY_OWNER_TOKEN', need),
    leadAgent: requireVariable(env, 'BOXXY_LEAD_AGENT_TOKEN', need),
    deploy: requireVariable(env, 'BOXXY_DEPLOY_TOKEN', need),
  };

  if (new Set(Object.values(tokens)).size < 3) {
    throw new Error(
      'BOXXY_OWNER_TOKEN, BOXXY_LEAD_AGENT_TOKEN and BOXXY_DEPLOY_TOKEN must each hold a token of its own',
    );
  }

  return tokens;
}

function findBackup(
  env: Environment,
  backupImage: BackupImage | undefined,
): BoxxyBackupInputs | undefined {
  const backup = findResticBackup(env, {
    prefix: 'BOXXY',
    label: "the boxxy server's backup",
    path: 'boxxy',
  });

  if (backup === undefined) {
    return undefined;
  }

  if (backupImage === undefined) {
    throw new Error(
      'the boxxy backup runs in stack config "atcGateway.backupImage", which is unset: set atcGateway, or unset the BOXXY backup variables',
    );
  }

  return {
    image: backupImage.reference,
    secrets: {
      repository: secret(backup.repository),
      password: secret(backup.password),
      accessKeyID: secret(backup.accessKeyID),
      secretAccessKey: secret(backup.secretAccessKey),
    },
  };
}

const appIDPattern = /^[1-9]\d*$/u;

// The merge job signs a JWT with the key at each call, so a key of the wrong shape fails every
// merge; the deploy checks the shapes first, naming the variable and never its value.
function requireGithubApp(env: Environment): BoxxyInputs['secrets']['githubApp'] {
  const appID = requireVariable(env, 'BOXXY_GITHUB_APP_ID', need);
  const privateKey = requireVariable(env, 'BOXXY_GITHUB_APP_PRIVATE_KEY', need);

  if (!appIDPattern.test(appID) || !Number.isSafeInteger(Number(appID))) {
    throw new Error("BOXXY_GITHUB_APP_ID must be the App's numeric ID");
  }

  if (!isRSAPrivateKey(privateKey)) {
    throw new Error("BOXXY_GITHUB_APP_PRIVATE_KEY must be the App's RSA private key, in PEM form");
  }

  return { appID: secret(appID), privateKey: secret(privateKey) };
}

// GitHub takes only an RS256 JWT, so a key of any other type can't sign it
function isRSAPrivateKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === 'rsa';
  } catch {
    return false;
  }
}
