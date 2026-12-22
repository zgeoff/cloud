import { match } from 'ts-pattern';
import type { ManifestReadOptions } from './types.ts';

export type RegistryAnswer =
  | { readonly digest: string }
  | { readonly missing: true }
  | { readonly error: string };

const retryDelaysMs = [10_000, 30_000, 60_000] as const;

export async function tryReadManifestDigest(
  name: string,
  reference: string,
  options: Readonly<ManifestReadOptions>,
): Promise<RegistryAnswer> {
  let reply = await tryReadOnce(name, reference, options.githubToken);

  for (const [index, delayMs] of retryDelaysMs.entries()) {
    if (!isRetryableReply(reply)) {
      return reply.answer;
    }

    options.printErr(
      `reading the manifest of ${formatImageReference(name, reference)} failed (${formatAnswer(reply.answer)}); try ${index + 2} of ${retryDelaysMs.length + 1} in ${delayMs / 1000} s\n`,
    );

    await options.clock.sleep(delayMs);

    reply = await tryReadOnce(name, reference, options.githubToken);
  }

  return reply.answer;
}

type ManifestReply =
  | { readonly kind: 'status'; readonly status: number; readonly answer: RegistryAnswer }
  | { readonly kind: 'network-error'; readonly answer: { readonly error: string } }
  | { readonly kind: 'failed'; readonly answer: { readonly error: string } };

async function tryReadOnce(
  name: string,
  reference: string,
  githubToken: string | undefined,
): Promise<ManifestReply> {
  try {
    const answered = await readManifestDigest(name, reference, githubToken);

    return { kind: 'status', status: answered.status, answer: answered.answer };
  } catch (error) {
    return {
      kind: error instanceof NetworkError ? 'network-error' : 'failed',
      answer: { error: error instanceof Error ? error.message : String(error) },
    };
  }
}

// what the registry or its token realm answered, with the HTTP status of that answer
interface StatusAnswer {
  readonly status: number;
  readonly answer: RegistryAnswer;
}

async function readManifestDigest(
  name: string,
  reference: string,
  githubToken: string | undefined,
): Promise<StatusAnswer> {
  const location = resolveRegistry(name);
  const url = `https://${location.host}/v2/${location.repository}/manifests/${reference}`;

  const first = await sendManifestHead(url, undefined);

  // a registry that wants a token answers 401 with a Bearer challenge, whose realm hands out a
  // pull token
  if (first.status !== 401) {
    return toStatusAnswer(first);
  }

  // another registry may name ghcr.io's realm in its challenge, and would get the pull token
  const realmToken = location.host === 'ghcr.io' ? githubToken : undefined;

  const pull = await readPullToken(first.headers.get('www-authenticate'), realmToken);

  if (pull.kind === 'refused') {
    return pull;
  }

  const authorized = await sendManifestHead(url, pull.token);

  return toStatusAnswer(authorized);
}

function resolveRegistry(name: string): { readonly host: string; readonly repository: string } {
  const [first = '', ...rest] = name.split('/');

  if (rest.length > 0 && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    return { host: first, repository: rest.join('/') };
  }

  // Docker Hub's names carry no host, and an official image's name no namespace
  return { host: 'registry-1.docker.io', repository: rest.length > 0 ? name : `library/${name}` };
}

// an image index or a single manifest, in OCI's or Docker's media type: the registry answers with
// the digest of whichever the tag names, which is what a pin holds
const manifestTypes = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
].join(', ');

interface RegistryResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

function sendManifestHead(url: string, token: string | undefined): Promise<RegistryResponse> {
  return sendRequest(url, {
    method: 'HEAD',
    headers: {
      accept: manifestTypes,
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
  });
}

// the only failures another try can get past: no whole response arrived
class NetworkError extends Error {
  override readonly name = 'NetworkError';
}

async function sendRequest(url: string | URL, init: RequestInit): Promise<RegistryResponse> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    const body = await response.text();

    return { status: response.status, headers: response.headers, body };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    throw new NetworkError(message);
  }
}

function toStatusAnswer(response: RegistryResponse): StatusAnswer {
  return {
    status: response.status,
    answer: toRegistryAnswer(response.status, response.headers.get('docker-content-digest')),
  };
}

function toRegistryAnswer(status: number, digest: string | null): RegistryAnswer {
  if (status === 404) {
    return { missing: true };
  }

  // ghcr.io answers 401 or 403 when the token cannot read a private package
  if (status === 401 || status === 403) {
    return { error: `the registry answered ${status}: the credential cannot read it` };
  }

  if (status !== 200) {
    return { error: `the registry answered ${status}` };
  }

  return digest === null ? { error: 'the registry named no digest' } : { digest };
}

type PullToken =
  | { readonly kind: 'token'; readonly token: string }
  | { readonly kind: 'refused'; readonly status: number; readonly answer: RegistryAnswer };

async function readPullToken(
  challenge: string | null,
  githubToken: string | undefined,
): Promise<PullToken> {
  const parameters = parseChallenge(challenge ?? '');
  const realm = parameters.get('realm');

  if (realm === undefined) {
    return {
      kind: 'refused',
      status: 401,
      answer: { error: 'the registry answered 401 without a Bearer realm' },
    };
  }

  const url = buildTokenURL(realm, parameters);

  // ghcr.io's realm takes a GitHub token as the password of basic auth, with any user name
  const headers: Readonly<Record<string, string>> =
    githubToken !== undefined && url.protocol === 'https:' && url.host === 'ghcr.io'
      ? { authorization: `Basic ${btoa(`x:${githubToken}`)}` }
      : {};

  const response = await sendRequest(url, { headers });

  if (response.status !== 200) {
    return {
      kind: 'refused',
      status: response.status,
      answer: { error: `the token realm answered ${response.status}` },
    };
  }

  const body: unknown = JSON.parse(response.body);
  const token = findToken(body);

  return token === undefined
    ? {
        kind: 'refused',
        status: response.status,
        answer: { error: 'the token realm answered without a token' },
      }
    : { kind: 'token', token };
}

function parseChallenge(challenge: string): ReadonlyMap<string, string> {
  if (!/^bearer\s/iu.test(challenge)) {
    return new Map();
  }

  const parameters = new Map<string, string>();

  // Bearer realm="…",service="…",scope="…"
  for (const parameter of challenge.matchAll(/(?<key>\w+)="(?<value>[^"]*)"/gu)) {
    parameters.set(parameter.groups?.['key'] ?? '', parameter.groups?.['value'] ?? '');
  }

  return parameters;
}

function buildTokenURL(realm: string, parameters: ReadonlyMap<string, string>): URL {
  const url = new URL(realm);

  for (const key of ['service', 'scope']) {
    const value = parameters.get(key);

    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }

  return url;
}

function findToken(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }

  const fields: Readonly<Record<string, unknown>> = { ...body };

  // a token realm answers with token, access_token, or both
  const token = fields['token'] ?? fields['access_token'];

  return typeof token === 'string' && token !== '' ? token : undefined;
}

function isRetryableReply(reply: ManifestReply): boolean {
  return match(reply)
    .with({ kind: 'network-error' }, () => true)
    .with({ kind: 'status' }, (answered) => isRetryableStatus(answered.status))
    .with({ kind: 'failed' }, () => false)
    .exhaustive();
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function formatImageReference(name: string, reference: string): string {
  return reference.startsWith('sha256:') ? `${name}@${reference}` : `${name}:${reference}`;
}

function formatAnswer(answer: RegistryAnswer): string {
  if ('error' in answer) {
    return answer.error;
  }

  return 'digest' in answer ? answer.digest : 'missing';
}
