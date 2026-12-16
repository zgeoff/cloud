import type { KeyObject } from 'node:crypto';
import { isRecord } from '@zgeoff/std';
import { buildAppJWT } from './build-app-jwt.ts';

export interface InstallationTokenRequest {
  readonly clientID: string;
  readonly installationID: string;
  readonly privateKey: KeyObject;
  readonly fetch: typeof globalThis.fetch;
  readonly nowMs: number;
}

export type CreatedInstallationToken =
  | { readonly kind: 'created'; readonly token: string; readonly expiresAtMs: number }
  | { readonly kind: 'refused'; readonly message: string };

// The read permissions the token asks for: the changed-paths function reads pull requests and their
// comparisons, and the atc plug-in reads each repo's default branch. GitHub refuses a permission
// the installation lacks with 422.
const readPermissions = { contents: 'read', pull_requests: 'read', metadata: 'read' } as const;

// Mints a read-only token of the App's installation. The message names the App's client ID, the
// installation and GitHub's status, and never the key or the JWT.
export async function createInstallationToken(
  request: InstallationTokenRequest,
): Promise<CreatedInstallationToken> {
  const path = `/app/installations/${request.installationID}/access_tokens`;
  const jwt = buildAppJWT(request.clientID, request.privateKey, request.nowMs);

  const response = await request
    .fetch(`https://api.github.com${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${jwt}`,
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'cloud-boxxy',
      },
      body: JSON.stringify({ permissions: readPermissions }),
    })
    .catch((error: unknown) => String(error));

  const failure = `the GitHub App ${request.clientID} could not mint a token on installation ${request.installationID}`;

  if (typeof response === 'string') {
    return { kind: 'refused', message: `${failure}: POST ${path} failed: ${response}` };
  }

  const body: unknown = await response.json().catch(() => undefined);

  const minted = response.status === 201 ? findMintedToken(body) : undefined;

  if (minted === undefined) {
    return {
      kind: 'refused',
      message: `${failure}: GitHub answered ${response.status} to POST ${path}`,
    };
  }

  return { kind: 'created', ...minted };
}

// GitHub's answer: the token and the time it expires, an ISO 8601 date
function findMintedToken(
  body: unknown,
): { readonly token: string; readonly expiresAtMs: number } | undefined {
  if (
    !isRecord(body) ||
    typeof body['token'] !== 'string' ||
    typeof body['expires_at'] !== 'string'
  ) {
    return undefined;
  }

  const expiresAtMs = Date.parse(body['expires_at']);

  return Number.isNaN(expiresAtMs) ? undefined : { token: body['token'], expiresAtMs };
}
