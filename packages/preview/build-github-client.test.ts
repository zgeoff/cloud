import { expect, test } from 'bun:test';
import { verify } from 'node:crypto';
import { systemClock } from '@zgeoff/std';
import { createFakeClock } from '@zgeoff/testing/clock';
import { HttpResponse } from 'msw';
import { buildGitHubClient, previewCommentMarker } from './build-github-client.ts';
import { githubAPIURL } from './src/test-utils/github-api-url.ts';
import { github } from './src/test-utils/network.ts';
import { replaceGitHubAnswer } from './src/test-utils/replace-github-answer.ts';
import { seedAppInstallation } from './src/test-utils/seed-app-installation.ts';
import { stubApp, stubAppPublicKey } from './src/test-utils/stub-app.ts';

function setupTest() {
  // GitHub checks the App's JWT by the real time, and the JWT holds whole seconds
  const clock = createFakeClock({ startMs: Math.floor(systemClock.now() / 1000) * 1000 });

  return { clock, client: buildGitHubClient(githubAPIURL, stubApp, clock.now) };
}

test('it mints a new installation token for each call, so no token outlives its call', async () => {
  const ctx = setupTest();
  const installation = seedAppInstallation(['acme/greenhouse']);

  github.installations.update(installation.id, { tokens: ['ghs_first', 'ghs_second'] });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  await ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  await ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  expect(github.tokens.list().map((token) => token.token)).toStrictEqual([
    'ghs_first',
    'ghs_second',
  ]);

  // the App's own JWT, which starts with its base64url header, asks for each token
  const asApp = expect.toStartWith('Bearer eyJ');
  const lookup = 'GET /repos/acme/greenhouse/installation';
  const mint = `POST /app/installations/${installation.id}/access_tokens`;

  const read =
    'GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

  expect(
    github.requests.map((sent) => [`${sent.method} ${sent.path}`, sent.headers['authorization']]),
  ).toStrictEqual([
    [lookup, asApp],
    [mint, asApp],
    [read, 'Bearer ghs_first'],
    [lookup, asApp],
    [mint, asApp],
    [read, 'Bearer ghs_second'],
  ]);
});

test('it scopes each installation token to the one repository the call touches', async () => {
  const ctx = setupTest();
  const installation = seedAppInstallation(['nursery/seedlings', 'nursery/orchids']);

  github.installations.update(installation.id, { tokens: ['ghs_first'] });

  github.commits.seed({
    repo: 'nursery/seedlings',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  // GitHub times the token in whole seconds
  const mintedFromMs = Math.floor(Date.now() / 1000) * 1000;

  await ctx.client.readComposeFile('nursery/seedlings', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  const mintedToMs = Date.now();
  const minted = github.tokens.list();

  expect(minted).toStrictEqual([
    {
      token: 'ghs_first',
      installationID: installation.id,
      repos: ['nursery/seedlings'],
      expiresAt: expect.toBeString(),
    },
  ]);

  expect(Date.parse(minted[0]?.expiresAt ?? '')).toBeWithin(
    mintedFromMs + 3_600_000,
    mintedToMs + 3_600_000 + 1,
  );
});

test("it signs the App's JWT with its key, issued by its client ID from a minute before now to nine minutes after", async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  await ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  const [header = '', claims = '', signature = ''] =
    github.requests
      .find((sent) => sent.path === '/repos/acme/greenhouse/installation')
      ?.headers['authorization']?.slice('Bearer '.length)
      .split('.') ?? [];

  expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toStrictEqual({
    alg: 'RS256',
    typ: 'JWT',
  });

  expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toStrictEqual({
    iat: ctx.clock.now() / 1000 - 60,
    exp: ctx.clock.now() / 1000 + 540,
    iss: 'Iv23liStubPreviewApp',
  });

  expect(
    verify(
      'sha256',
      Buffer.from(`${header}.${claims}`),
      stubAppPublicKey,
      Buffer.from(signature, 'base64url'),
    ),
  ).toBeTrue();
});

test('it rejects an installation answer whose ID is not a number', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/installation',
    build: () => HttpResponse.json({ id: '7001', account: { login: 'acme' } }),
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['id'] }] });
});

test('it rejects an access token answer without a token', async () => {
  const ctx = setupTest();
  const installation = seedAppInstallation(['acme/greenhouse']);

  replaceGitHubAnswer({
    method: 'POST',
    path: `/app/installations/${installation.id}/access_tokens`,
    build: () => HttpResponse.json({}, { status: 201 }),
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['token'] }] });
});

test('it rejects a call to a repository the App is not installed on', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/orchard']);

  github.repos.seed({ fullName: 'acme/greenhouse', private: true });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/installation: HTTP 404: Not Found',
  );
});

test('#readComposeFile reads preview/compose.yaml at the commit', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services:\n  web: {}\n' },
  });

  const result = await ctx.client.readComposeFile(
    'acme/greenhouse',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

  expect(result).toBe('services:\n  web: {}\n');
});

test('#readComposeFile returns null for a commit without the file', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'README.md': '# greenhouse\n' },
  });

  const result = await ctx.client.readComposeFile(
    'acme/greenhouse',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

  expect(result).toBeNull();
});

test('#readComposeFile rejects when GitHub fails', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/contents/preview/compose.yaml',
    build: () => HttpResponse.json({ message: 'Bad credentials' }, { status: 401 }),
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 401: Bad credentials',
  );
});

test('#readComposeFile rejects with the bare status when GitHub fails with a body that is not JSON', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/contents/preview/compose.yaml',
    build: () => new HttpResponse('<html>Bad gateway</html>', { status: 502 }),
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 502',
  );
});

test('#readComposeFile rejects with the permission GitHub names when the App lacks one', async () => {
  const ctx = setupTest();
  const installation = seedAppInstallation(['acme/greenhouse']);

  github.installations.update(installation.id, { permissions: { pull_requests: 'write' } });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 403: Resource not accessible by integration (the App needs contents=read)',
  );
});

test('#readComposeFile rejects with the status and the permission when the refusal body breaks off', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/contents/preview/compose.yaml',
    build: () =>
      new HttpResponse(
        new ReadableStream({
          start: (controller) => {
            controller.error(new Error('connection reset'));
          },
        }),
        { status: 403, headers: { 'x-accepted-github-permissions': 'contents=read' } },
      ),
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 403 (the App needs contents=read)',
  );
});

test('#updatePreviewComment posts a comment that starts with the marker', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    head: 'fern-beds',
    files: { 'beds.txt': 'ferns\n' },
  });

  await ctx.client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' });

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nfirst`,
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test("#updatePreviewComment posts its own comment when another user's comment carries the marker", async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    head: 'fern-beds',
    files: { 'beds.txt': 'ferns\n' },
  });

  const quoted = github.issueComments.seed({
    author: 'fern-reviewer',
    repo: 'acme/greenhouse',
    number: 17,
    body: `${previewCommentMarker}\nquoted from the preview`,
  });

  await ctx.client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' });

  expect(github.issueComments.list()).toStrictEqual([
    quoted,
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nfirst`,
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
  ]);
});

test('#updatePreviewComment edits the marked comment past the first page of comments', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    head: 'fern-beds',
    files: { 'beds.txt': 'ferns\n' },
  });

  for (let note = 1; note <= 100; note += 1) {
    github.issueComments.seed({
      author: 'fern-reviewer',
      repo: 'acme/greenhouse',
      number: 17,
      body: `a review note ${note}`,
    });
  }

  const marked = github.issueComments.seed({
    author: 'acme-previews[bot]',
    repo: 'acme/greenhouse',
    number: 17,
    body: `${previewCommentMarker}\nfirst`,
  });

  await ctx.client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'second' });

  expect(github.issueComments.list()).toBeArrayOfSize(101);
  expect(github.issueComments.read(marked.id)?.body).toBe(`${previewCommentMarker}\nsecond`);
});

test('#readComposeFile rejects a contents answer whose content is not a string', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/contents/preview/compose.yaml',
    build: () => HttpResponse.json({ type: 'file', encoding: 'base64', content: 42 }),
  });

  await expect(
    ctx.client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['content'] }] });
});

test('#updatePreviewComment rejects an App answer without a slug', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  replaceGitHubAnswer({
    method: 'GET',
    path: '/app',
    build: () => HttpResponse.json({ name: 'Acme previews' }),
  });

  await expect(
    ctx.client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' }),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['slug'] }] });
});

test('#updatePreviewComment rejects a comments page whose comment has no ID', async () => {
  const ctx = setupTest();

  seedAppInstallation(['acme/greenhouse']);

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    head: 'fern-beds',
    files: { 'beds.txt': 'ferns\n' },
  });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/issues/17/comments',
    build: () => HttpResponse.json([{ body: 'hello', user: { login: 'acme-previews[bot]' } }]),
  });

  await expect(
    ctx.client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' }),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: [0, 'id'] }] });
});
