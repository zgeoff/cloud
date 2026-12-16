import type { KeyObject } from 'node:crypto';
import { sign } from 'node:crypto';

// GitHub refuses a JWT that expires more than 10 minutes ahead, and backdating the issue time
// covers a clock that runs ahead of GitHub's
// (docs.github.com/en/apps: generating-a-json-web-token-jwt-for-a-github-app)
const issuedEarlySeconds = 60;
const lifetimeSeconds = 600;

// The App's JWT, signed RS256 with its private key, which GitHub takes to mint an installation's
// token. GitHub takes the App's client ID as the issuer.
export function buildAppJWT(clientID: string, privateKey: KeyObject, nowMs: number): string {
  const issuedAt = Math.floor(nowMs / 1000) - issuedEarlySeconds;
  const header = toBase64URL(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));

  const claims = toBase64URL(
    JSON.stringify({ iat: issuedAt, exp: issuedAt + lifetimeSeconds, iss: clientID }),
  );

  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), privateKey);

  return `${header}.${claims}.${signature.toString('base64url')}`;
}

function toBase64URL(text: string): string {
  return Buffer.from(text).toString('base64url');
}
