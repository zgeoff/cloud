import { expect, mock, test } from 'bun:test';
import { verify } from 'node:crypto';
import { systemClock } from '@zgeoff/std';
import { createFakeClock } from '@zgeoff/testing/clock';
import { HttpResponse, http } from 'msw';
import { buildGitHubClient, previewCommentMarker } from './build-github-client.ts';
import {
  composeFiles,
  installationTokens,
  issueComments,
  uninstalledRepos,
} from './src/test-utils/constants.ts';
import { githubAPIURL } from './src/test-utils/github-api-url.ts';
import { network } from './src/test-utils/network.ts';
import { stubApp, stubAppPublicKey } from './src/test-utils/stub-app.ts';

test('it mints a new installation token for each call, so no token outlives its call', async () => {
  composeFiles.set('acme/greenhouse@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'services: {}\n');

  const recordAuthorization = mock((authorization: string | null) => authorization);

  // an answer of nothing passes the request on to the stand-in's own handler
  network.use(
    http.all('*', (info) => {
      recordAuthorization(info.request.headers.get('authorization'));
    }),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  await client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  expect(installationTokens.map((token) => token.token)).toStrictEqual(['ghs_stub1', 'ghs_stub2']);

  expect(
    recordAuthorization.mock.calls
      .flat()
      .filter((authorization) => authorization?.startsWith('Bearer ghs_') === true),
  ).toStrictEqual(['Bearer ghs_stub1', 'Bearer ghs_stub2']);
});

test('it scopes each installation token to the one repository the call touches', async () => {
  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.readComposeFile('nursery/seedlings', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  expect(installationTokens).toStrictEqual([
    { token: 'ghs_stub1', repos: ['nursery/seedlings'], expiresAt: expect.toBeValidDate() },
  ]);
});

test("it signs the App's JWT with its key, issued by its client ID from a minute before now to nine minutes after", async () => {
  const clock = createFakeClock({ startMs: Math.floor(systemClock.now() / 1000) * 1000 });
  const recordJWT = mock((authorization: string) => authorization);

  // an answer of nothing passes the request on to the stand-in's own handler
  network.use(
    http.get(`${githubAPIURL}/repos/acme/greenhouse/installation`, (info) => {
      recordJWT(info.request.headers.get('authorization') ?? '');
    }),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, clock.now);

  await client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  const [header = '', claims = '', signature = ''] =
    recordJWT.mock.calls.at(0)?.[0].slice('Bearer '.length).split('.') ?? [];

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
  network.use(
    http.get(`${githubAPIURL}/repos/acme/greenhouse/installation`, () =>
      HttpResponse.json({ id: '7001', account: { login: 'acme' } }),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['id'] }] });
});

test('it rejects an access token answer without a token', async () => {
  network.use(
    http.post(`${githubAPIURL}/app/installations/:id/access_tokens`, () =>
      HttpResponse.json({}, { status: 201 }),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['token'] }] });
});

test('it rejects a call to a repository the App is not installed on', async () => {
  uninstalledRepos.add('acme/greenhouse');

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/installation: HTTP 404: Not Found',
  );
});

test('#readComposeFile reads preview/compose.yaml at the commit', async () => {
  composeFiles.set(
    'acme/greenhouse@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'services:\n  web: {}\n',
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  const result = await client.readComposeFile(
    'acme/greenhouse',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

  expect(result).toBe('services:\n  web: {}\n');
});

test('#readComposeFile returns null for a commit without the file', async () => {
  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  const result = await client.readComposeFile(
    'acme/greenhouse',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );

  expect(result).toBeNull();
});

test('#readComposeFile rejects when GitHub fails', async () => {
  network.use(
    http.get(`${githubAPIURL}/repos/acme/greenhouse/contents/preview/compose.yaml`, () =>
      HttpResponse.json({ message: 'Bad credentials' }, { status: 401 }),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 401: Bad credentials',
  );
});

test('#readComposeFile rejects with the bare status when GitHub fails with a body that is not JSON', async () => {
  network.use(
    http.get(
      `${githubAPIURL}/repos/acme/greenhouse/contents/preview/compose.yaml`,
      () => new HttpResponse('<html>Bad gateway</html>', { status: 502 }),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 502',
  );
});

test('#readComposeFile rejects with the permission GitHub names when the App lacks one', async () => {
  // GitHub's answer to an App without a permission (docs.github.com/en/rest:
  // authentication/permissions-required-for-github-apps)
  network.use(
    http.get(`${githubAPIURL}/repos/acme/greenhouse/contents/preview/compose.yaml`, () =>
      HttpResponse.json(
        { message: 'Resource not accessible by integration', status: '403' },
        { status: 403, headers: { 'x-accepted-github-permissions': 'contents=read' } },
      ),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 403: Resource not accessible by integration (the App needs contents=read)',
  );
});

test('#readComposeFile rejects with the status and the permission when the refusal body breaks off', async () => {
  network.use(
    http.get(
      `${githubAPIURL}/repos/acme/greenhouse/contents/preview/compose.yaml`,
      () =>
        new HttpResponse(
          new ReadableStream({
            start: (controller) => {
              controller.error(new Error('connection reset'));
            },
          }),
          { status: 403, headers: { 'x-accepted-github-permissions': 'contents=read' } },
        ),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toThrowWithMessage(
    Error,
    'GitHub GET /repos/acme/greenhouse/contents/preview/compose.yaml?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: HTTP 403 (the App needs contents=read)',
  );
});

test('#updatePreviewComment posts a comment that starts with the marker', async () => {
  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' });

  expect(issueComments).toStrictEqual([
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nfirst`,
    },
  ]);
});

test("#updatePreviewComment posts its own comment when another user's comment carries the marker", async () => {
  issueComments.push({
    id: 1,
    author: 'fern-reviewer',
    repo: 'acme/greenhouse',
    number: 17,
    body: `${previewCommentMarker}\nquoted from the preview`,
  });

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' });

  expect(issueComments).toStrictEqual([
    {
      id: 1,
      author: 'fern-reviewer',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nquoted from the preview`,
    },
    {
      id: expect.toBeNumber(),
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nfirst`,
    },
  ]);
});

test('#updatePreviewComment edits the marked comment past the first page of comments', async () => {
  issueComments.push(
    ...Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      author: 'fern-reviewer',
      repo: 'acme/greenhouse',
      number: 17,
      body: `a review note ${index}`,
    })),
    {
      id: 101,
      author: 'acme-previews[bot]',
      repo: 'acme/greenhouse',
      number: 17,
      body: `${previewCommentMarker}\nfirst`,
    },
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'second' });

  expect(issueComments).toBeArrayOfSize(101);

  expect(issueComments.find((comment) => comment.id === 101)?.body).toBe(
    `${previewCommentMarker}\nsecond`,
  );
});

test('#readComposeFile rejects a contents answer whose content is not a string', async () => {
  network.use(
    http.get(`${githubAPIURL}/repos/acme/greenhouse/contents/preview/compose.yaml`, () =>
      HttpResponse.json({ type: 'file', encoding: 'base64', content: 42 }),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.readComposeFile('acme/greenhouse', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['content'] }] });
});

test('#updatePreviewComment rejects an App answer without a slug', async () => {
  network.use(http.get(`${githubAPIURL}/app`, () => HttpResponse.json({ name: 'Acme previews' })));

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' }),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: ['slug'] }] });
});

test('#updatePreviewComment rejects a comments page whose comment has no ID', async () => {
  network.use(
    http.get(`${githubAPIURL}/repos/acme/greenhouse/issues/17/comments`, () =>
      HttpResponse.json([{ body: 'hello', user: { login: 'acme-previews[bot]' } }]),
    ),
  );

  const client = buildGitHubClient(githubAPIURL, stubApp, systemClock.now);

  await expect(
    client.updatePreviewComment({ repo: 'acme/greenhouse', number: 17, body: 'first' }),
  ).rejects.toMatchObject({ name: 'ZodError', issues: [{ path: [0, 'id'] }] });
});
