import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { startStubGitHubAPI } from './start-stub-github-api.ts';

async function setupTest() {
  const temp = createTempDir('start-stub-github-api-');
  const home = join(temp.path, 'home');
  const download = join(temp.path, 'download');

  await mkdir(home);
  await mkdir(download);

  // each client runs with a home in the test's folder and no environment of the host's
  const client = ['env', '-i', `HOME=${home}`, `TMPDIR=${temp.path}`];

  const api = await startStubGitHubAPI(temp.path);

  // curl that trusts the stand-in's certificate; prints the body, a space, then the status
  const curl = [
    ...client,
    'PATH=/usr/bin:/bin',
    'curl',
    '-q',
    '--noproxy',
    '*',
    '-sS',
    '--max-time',
    '5',
    '--cacert',
    api.certificate,
    '-w',
    ' %{http_code}',
  ];

  return {
    directory: temp.path,
    download,
    client,
    curl,
    api,
    url: `https://127.0.0.1:${api.port}`,
  };
}

test('it answers a release lookup by tag with githubs 404', async () => {
  const ctx = await setupTest();

  const result = await run([
    ...ctx.curl,
    `${ctx.url}/api/v3/repos/zgeoff/atc/releases/tags/v1.0.0`,
  ]);

  expect(result.stdout).toBe(
    '{"message":"Not Found","documentation_url":"https://docs.github.com/rest/releases/releases#get-a-release-by-tag-name","status":"404"} 404',
  );

  expect(ctx.api.requests).toStrictEqual(['GET /api/v3/repos/zgeoff/atc/releases/tags/v1.0.0']);
  expect(ctx.api.unexpected).toStrictEqual([]);
});

test('it answers the release by tag query with a null release', async () => {
  const ctx = await setupTest();

  const result = await run([
    ...ctx.curl,
    '--data',
    '{"query":"query RepositoryReleaseByTag($tagName:String!){x}","variables":{"tagName":"v1.0.0"}}',
    `${ctx.url}/api/graphql`,
  ]);

  expect(result.stdout).toBe('{"data":{"repository":{"release":null}}} 200');

  expect(ctx.api.requests).toStrictEqual([
    'POST /api/graphql RepositoryReleaseByTag tagName=v1.0.0',
  ]);

  expect(ctx.api.unexpected).toStrictEqual([]);
});

test('it fails closed on another path', async () => {
  const ctx = await setupTest();
  const result = await run([...ctx.curl, `${ctx.url}/api/v3/repos/zgeoff/atc/releases/latest`]);

  expect(result.stdout).toBe(
    '{"message":"stub-github-api: unexpected GET /api/v3/repos/zgeoff/atc/releases/latest"} 500',
  );

  expect(ctx.api.unexpected).toStrictEqual(['GET /api/v3/repos/zgeoff/atc/releases/latest']);
  expect(ctx.api.requests).toStrictEqual([]);
});

test('it fails closed on another graphql query', async () => {
  const ctx = await setupTest();

  const result = await run([
    ...ctx.curl,
    '--data',
    '{"query":"query UserCurrent{viewer{login}}"}',
    `${ctx.url}/api/graphql`,
  ]);

  expect(result.stdout).toBe('{"message":"stub-github-api: unexpected POST /api/graphql"} 500');
  expect(ctx.api.unexpected).toStrictEqual(['POST /api/graphql']);
  expect(ctx.api.requests).toStrictEqual([]);
});

test('it fails closed on another method', async () => {
  const ctx = await setupTest();

  const result = await run([
    ...ctx.curl,
    '-X',
    'DELETE',
    `${ctx.url}/api/v3/repos/zgeoff/atc/releases/tags/v1.0.0`,
  ]);

  expect(result.stdout).toBe(
    '{"message":"stub-github-api: unexpected DELETE /api/v3/repos/zgeoff/atc/releases/tags/v1.0.0"} 500',
  );

  expect(ctx.api.unexpected).toStrictEqual([
    'DELETE /api/v3/repos/zgeoff/atc/releases/tags/v1.0.0',
  ]);

  expect(ctx.api.requests).toStrictEqual([]);
});

test('it fails closed on the release by tag query without a tag variable', async () => {
  const ctx = await setupTest();

  const result = await run([
    ...ctx.curl,
    '--data',
    '{"query":"query RepositoryReleaseByTag($tagName:String!){x}","variables":{}}',
    `${ctx.url}/api/graphql`,
  ]);

  expect(result.stdout).toBe('{"message":"stub-github-api: unexpected POST /api/graphql"} 500');
  expect(ctx.api.unexpected).toStrictEqual(['POST /api/graphql']);
  expect(ctx.api.requests).toStrictEqual([]);
});

// gh sends the two lookups at once, so the recorded order is not part of the contract
test('it makes a real gh release download report the release not found', async () => {
  const ctx = await setupTest();

  const gh = join(ctx.directory, 'gh');
  const certificates = join(ctx.directory, 'no-certs');

  await mkdir(gh);
  await mkdir(certificates);

  const result = await run([
    ...ctx.client,
    'PATH=/usr/local/bin:/usr/bin:/bin',
    `GH_CONFIG_DIR=${gh}`,
    'GH_TELEMETRY=0',
    'DO_NOT_TRACK=1',
    'GH_NO_UPDATE_NOTIFIER=1',
    `GH_HOST=127.0.0.1:${ctx.api.port}`,
    `SSL_CERT_FILE=${ctx.api.certificate}`,
    `SSL_CERT_DIR=${certificates}`,
    'gh',
    'release',
    'download',
    'v1.0.0',
    '-R',
    'zgeoff/atc',
    '-p',
    'atc',
    '-D',
    ctx.download,
  ]);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'release not found\n' });

  expect(ctx.api.requests.toSorted()).toStrictEqual([
    'GET /api/v3/repos/zgeoff/atc/releases/tags/v1.0.0',
    'POST /api/graphql RepositoryReleaseByTag tagName=v1.0.0',
  ]);

  expect(ctx.api.unexpected).toStrictEqual([]);
  expect(readdirSync(ctx.download)).toStrictEqual([]);
});
