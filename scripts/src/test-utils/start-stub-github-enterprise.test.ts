import { expect, test } from 'bun:test';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { startStubGitHubEnterprise } from './start-stub-github-enterprise.ts';

async function setupTest() {
  const directory = createTempDir('start-stub-github-enterprise-').path;
  const download = join(directory, 'download');

  await Promise.all(
    ['home', 'gh', 'no-certs', 'download'].map((name) => mkdir(join(directory, name))),
  );

  const stub = await startStubGitHubEnterprise(directory);

  return {
    github: stub.github,
    readDownloads: () => readdir(download),

    // the real gh with no environment of the host's
    runGh: (token: string, ...args: readonly string[]) =>
      run([
        'env',
        '-i',
        `HOME=${join(directory, 'home')}`,
        `TMPDIR=${directory}`,
        'PATH=/usr/local/bin:/usr/bin:/bin',
        `GH_CONFIG_DIR=${join(directory, 'gh')}`,
        'GH_TELEMETRY=0',
        'DO_NOT_TRACK=1',
        'GH_NO_UPDATE_NOTIFIER=1',
        `GH_HOST=${stub.host}`,
        `GH_ENTERPRISE_TOKEN=${token}`,
        `SSL_CERT_FILE=${stub.certificate}`,
        `SSL_CERT_DIR=${join(directory, 'no-certs')}`,
        'gh',
        ...args,
        '-D',
        download,
      ]),
  };
}

// gh sends the two lookups at once, so the recorded order is not part of the contract
test('it makes a real gh release download report the release not found', async () => {
  const ctx = await setupTest();

  ctx.github.repos.seed({ fullName: 'acme/kiln' });
  ctx.github.tokens.seed({ token: 'ghp_kiln', user: 'mira' });

  const result = await ctx.runGh(
    'ghp_kiln',
    'release',
    'download',
    'v1.0.0',
    '-R',
    'acme/kiln',
    '-p',
    'kiln',
  );

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'release not found\n' });

  expect(ctx.github.requests.map((sent) => `${sent.method} ${sent.path}`).toSorted()).toStrictEqual(
    ['GET /api/v3/repos/acme/kiln/releases/tags/v1.0.0', 'POST /api/graphql'],
  );

  const lookup: unknown = JSON.parse(
    ctx.github.requests.find((sent) => sent.path === '/api/graphql')?.body ?? '',
  );

  expect(lookup).toMatchObject({
    query: expect.toStartWith('query RepositoryReleaseByTag('),
    variables: { tagName: 'v1.0.0' },
  });

  const downloads = await ctx.readDownloads();

  expect(downloads).toStrictEqual([]);
});
