import { verify } from 'node:crypto';
import { isRecord } from '@zgeoff/std';
import { HttpResponse, http } from 'msw';
import { githubReads, installationTokens } from './constants.ts';
import { stubReadApp } from './stub-read-app.ts';

const githubAPIURL = 'https://api.github.com';

// GitHub's REST endpoints the install calls (docs.github.com/en/rest: apps/apps, repos/repos,
// pulls/pulls), with GitHub's status codes and the fields the install and its plug-ins read. Each
// read records the path and the authorization header it got.
export const handlers = [
  http.post(`${githubAPIURL}/app/installations/:id/access_tokens`, async (info) => {
    const issuedAtSeconds = findAppJWTIssuedAt(info.request);

    if (issuedAtSeconds === undefined) {
      return HttpResponse.json(
        { message: 'A JSON web token could not be decoded', status: '401' },
        { status: 401 },
      );
    }

    const installationID = String(info.params['id']);

    if (installationID !== stubReadApp.installationID) {
      return HttpResponse.json({ message: 'Not Found', status: '404' }, { status: 404 });
    }

    const body: unknown = await info.request.json();

    // The stand-in takes the JWT's issue time, less the minute the App backdates it by, as its
    // now, so a test's fake clock sets the hour each token lasts.
    const expiresAt = new Date((issuedAtSeconds + 60) * 1000 + 3_600_000).toISOString();

    const token = {
      token: `ghs_stubRead${installationTokens.length + 1}`,
      installationID,
      permissions: isRecord(body) ? body['permissions'] : undefined,
      expiresAt,
    };

    installationTokens.push(token);

    return HttpResponse.json({ token: token.token, expires_at: expiresAt }, { status: 201 });
  }),
  http.get(`${githubAPIURL}/repos/:owner/:name`, (info) => {
    githubReads.push(toGithubRead(info.request));

    return HttpResponse.json({ default_branch: 'main' });
  }),
  http.get(`${githubAPIURL}/repos/:owner/:name/pulls/:number`, (info) => {
    githubReads.push(toGithubRead(info.request));

    return HttpResponse.json({
      id: 7001,
      base: { sha: 'ba5e' },
      head: { sha: 'c0ffee' },
      changed_files: 1,
    });
  }),
];

// the JWT's issue time, in seconds, when the request carries an RS256 JWT signed with the App's
// key, issued by its client ID and expiring within 10 minutes of its issue
// (docs.github.com/en/apps: generating-a-json-web-token-jwt-for-a-github-app)
function findAppJWTIssuedAt(request: Request): number | undefined {
  const bearer = request.headers.get('authorization')?.replace(/^Bearer /u, '') ?? '';
  const [header, claims, signature, ...rest] = bearer.split('.');

  if (header === undefined || claims === undefined || signature === undefined || rest.length > 0) {
    return undefined;
  }

  const signed = verify(
    'sha256',
    Buffer.from(`${header}.${claims}`),
    stubReadApp.publicKey,
    Buffer.from(signature, 'base64url'),
  );

  const parsedHeader = parseBase64URLJSON(header);
  const parsed = parseBase64URLJSON(claims);

  if (
    !signed ||
    !isRecord(parsedHeader) ||
    parsedHeader['alg'] !== 'RS256' ||
    !isRecord(parsed) ||
    parsed['iss'] !== stubReadApp.clientID ||
    typeof parsed['iat'] !== 'number' ||
    typeof parsed['exp'] !== 'number' ||
    parsed['exp'] <= parsed['iat'] ||
    parsed['exp'] - parsed['iat'] > 600
  ) {
    return undefined;
  }

  return parsed['iat'];
}

function parseBase64URLJSON(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));

    return parsed;
  } catch {
    return undefined;
  }
}

function toGithubRead(request: Request): { path: string; authorization: string | null } {
  return {
    path: new URL(request.url).pathname,
    authorization: request.headers.get('authorization'),
  };
}
