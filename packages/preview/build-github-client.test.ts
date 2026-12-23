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

test('it mints a new installation token for each call, so no token outlives its call', async () => {
  const installation = seedAppInstallation(['acme/greenhouse']);

  github.installations.update(installation.id, { tokens: ['ghs_first', 'ghs_second'] });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  await client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  expect(github.tokens.list().map((token) => token.token)).toStrictEqual([
    'ghs_first',
    'ghs_second',
  ]);

  expect(
    github.requests
      .filter((sent) =>
        sent.path.startsWith('/repos/acme/greenhouse/contents/preview/compose.yaml?'),
      )
      .map((sent) => sent.headers['authorization']),
  ).toStrictEqual(['Bearer ghs_first', 'Bearer ghs_second']);
});

test('it scopes each installation token to the one repository the call touches', async () => {
  const installation = seedAppInstallation(['nursery/seedlings', 'nursery/orchids']);

  github.commits.seed({
    repo: 'nursery/seedlings',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.readComposeFile('nursery/seedlings', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  expect(github.tokens.list()).toStrictEqual([
    {
      token: expect.toStartWith('ghs_'),
      installationID: installation.id,
      repos: ['nursery/seedlings'],
      expiresAt: expect.toBeString(),
    },
  ]);
});

test("it signs the App's JWT with its key, issued by its client ID from a minute before now to nine minutes after", async () => {
  const clock = createFakeClock({ startMs: Math.floor(systemClock.now() / 1000) * 1000 });

  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, clock.now);

  await client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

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
    iat: clock.now() / 1000 - 60,
    exp: clock.now() / 1000 + 540,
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
  seedAppInstallation(['acme/greenhouse']);

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse/installation',
    build: () => HttpResponse.json({ id: '7001', account: { login: 'acme' } }),
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['id'] }] });
});

test('it rejects an access token answer without a token', async () => {
  const installation = seedAppInstallation(['acme/greenhouse']);

  replaceGitHubAnswer({
    method: 'POST',
    path: `/app/installations/${installation.id}/access_tokens`,
    build: () => HttpResponse.json({}, { status: 201 }),
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['token'] }] });
});

test('it rejects a call to a repository the App is not installed on', async () => {
  seedAppInstallation(['acme/orchard']);

  github.repos.seed({ fullName: 'acme/greenhouse', private: true });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/installation: HTTP 404: Not Found',
  );
});

test('#readComposeFile reads preview/compose.yaml at the commit', async () => {
  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services:\n  web: {}\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  const result = await client.readComposeFile(
    'acme/greenhouse',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

  expect(result).toBe('services:\n  web: {}\n');
});

test('#readComposeFile returns null for a commit without the file', async () => {
  seedAppInstallation(['acme/greenhouse']);

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'README.md': '# greenhouse\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  const result = await client.readComposeFile(
    'acme/greenhouse',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

  expect(result).toBeNull();
});

test('#readComposeFile rejects when GitHub fails', async () => {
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

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 401: Bad credentials',
  );
});

test('#readComposeFile rejects with the bare status when GitHub fails with a body that is not JSON', async () => {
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

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 502',
  );
});

test('#readComposeFile rejects with the permission GitHub names when the App lacks one', async () => {
  const installation = seedAppInstallation(['acme/greenhouse']);

  github.installations.update(installation.id, { permissions: { pull_requests: 'write' } });

  github.commits.seed({
    repo: 'acme/greenhouse',
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    files: { 'preview/compose.yaml': 'services: {}\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 403: Resource not accessible by integration (the App needs contents=read)',
  );
});

test('#readComposeFile rejects with the status and the permission when the refusal body breaks off', async () => {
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

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 403 (the App needs contents=read)',
  );
});

test('#updatePreviewComment posts a comment that starts with the marker', async () => {
  seedAppInstallation(['acme/greenhouse']);

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    head: 'fern-beds',
    files: { 'beds.txt': 'ferns\n' },
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' });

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
  seedAppInstallation(['acme/greenhouse']);

  github.pulls.seed({
    repo: 'acme/greenhouse',
    number: 17,
    head: 'fern-beds',
    files: { 'beds.txt': 'ferns\n' },
  });

  github.issueComments.seed({
    author: 'fern-reviewer',
    repo: 'acme/greenhouse',
    number: 17,
    body: `${previewCommentMarker}\nquoted from the preview`,
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' });

  expect(github.issueComments.list()).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'fern-reviewer',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nquoted from the preview`,
      createdAt: expect.toBeString(),
      updatedAt: expect.toBeString(),
    },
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

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'second' });

  expect(github.issueComments.list()).toBeArrayOfSize(101);
  expect(github.issueComments.read(marked.id)?.body).toBe(`${previewCommentMarker}\nsecond`);
});

test('#readComposeFile rejects a contents answer whose content is not a string', async () => {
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

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['content'] }] });
});

test('#updatePreviewComment rejects an App answer without a slug', async () => {
  seedAppInstallation(['acme/greenhouse']);

  replaceGitHubAnswer({
    method: 'GET',
    path: '/app',
    build: () => HttpResponse.json({ name: 'Acme previews' }),
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' }),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['slug'] }] });
});

test('#updatePreviewComment rejects a comments page whose comment has no ID', async () => {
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

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' }),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: [0, 'id'] }] });
});
