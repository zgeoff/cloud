import { expect, test } from 'bun:test';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { makeAnswerQueue } from '@zgeoff/testing/mocks';
import { HttpResponse, http } from 'msw';
import { network } from './src/test-utils/network.ts';
import { tryReadManifestDigest } from './try-read-manifest-digest.ts';

function setupTest() {
  const clock = createFakeClock();
  const errors: string[] = [];

  const read = async (name: string, reference: string, githubToken?: string) => {
    const reading = tryReadManifestDigest(name, reference, {
      githubToken,
      clock,
      printErr: (text) => {
        errors.push(text);
      },
    });

    let settled = false;

    const watch = (async () => {
      await reading;

      settled = true;
    })();

    await runClockUntil(clock, () => settled, { maxMs: 200_000 });
    await watch;

    return reading;
  };

  return { clock, errors, read };
}

test('it reads the digest a tag names, asking for an index or a manifest in either media type', async () => {
  const ctx = setupTest();
  const accepts: (string | null)[] = [];

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/backup/manifests/1.0.0-r2', (info) => {
      accepts.push(info.request.headers.get('accept'));

      return new HttpResponse(null, {
        status: 200,
        headers: { 'docker-content-digest': `sha256:${'1'.repeat(64)}` },
      });
    }),
  );

  const answer = await ctx.read('ghcr.io/zgeoff/backup', '1.0.0-r2');

  expect(answer).toStrictEqual({ digest: `sha256:${'1'.repeat(64)}` });

  expect(accepts).toStrictEqual([
    'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json',
  ]);
});

test('it reads a manifest by its digest', async () => {
  const ctx = setupTest();

  network.use(
    http.head(
      `https://gcr.io/v2/distroless/cc/manifests/sha256:${'6'.repeat(64)}`,
      () =>
        new HttpResponse(null, {
          status: 200,
          headers: { 'docker-content-digest': `sha256:${'6'.repeat(64)}` },
        }),
    ),
  );

  const answer = await ctx.read('gcr.io/distroless/cc', `sha256:${'6'.repeat(64)}`);

  expect(answer).toStrictEqual({ digest: `sha256:${'6'.repeat(64)}` });
});

test('it answers missing when the registry serves no such manifest', async () => {
  const ctx = setupTest();

  network.use(
    http.head(`https://gcr.io/v2/distroless/cc/manifests/sha256:${'6'.repeat(64)}`, () =>
      HttpResponse.json(
        { errors: [{ code: 'MANIFEST_UNKNOWN', message: 'manifest unknown' }] },
        { status: 404 },
      ),
    ),
  );

  const answer = await ctx.read('gcr.io/distroless/cc', `sha256:${'6'.repeat(64)}`);

  expect(answer).toStrictEqual({ missing: true });
});

test("it takes an anonymous pull token from the registry's Bearer challenge", async () => {
  const ctx = setupTest();

  network.use(
    http.head('https://registry-1.docker.io/v2/example/builder/manifests/2.30.0', (info) =>
      info.request.headers.get('authorization') === 'Bearer pull-token-7'
        ? new HttpResponse(null, {
            status: 200,
            headers: { 'docker-content-digest': `sha256:${'4'.repeat(64)}` },
          })
        : new HttpResponse(null, {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:example/builder:pull"',
            },
          }),
    ),
    http.get('https://auth.docker.io/token', (info) => {
      const query = new URL(info.request.url).searchParams;

      return query.get('service') === 'registry.docker.io' &&
        query.get('scope') === 'repository:example/builder:pull'
        ? HttpResponse.json({ token: 'pull-token-7', access_token: 'pull-token-7' })
        : HttpResponse.json({ errors: [{ code: 'DENIED' }] }, { status: 403 });
    }),
  );

  const answer = await ctx.read('example/builder', '2.30.0');

  expect(answer).toStrictEqual({ digest: `sha256:${'4'.repeat(64)}` });
});

test("it pays for ghcr.io's pull token with the GitHub token, which reads a private package", async () => {
  const ctx = setupTest();
  const realmAuthorizations: (string | null)[] = [];

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', (info) =>
      info.request.headers.get('authorization') === 'Bearer pull-token-9'
        ? new HttpResponse(null, {
            status: 200,
            headers: { 'docker-content-digest': `sha256:${'6'.repeat(64)}` },
          })
        : new HttpResponse(null, {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:zgeoff/atc-gateway:pull"',
            },
          }),
    ),
    http.get('https://ghcr.io/token', (info) => {
      const authorization = info.request.headers.get('authorization');

      realmAuthorizations.push(authorization);

      return authorization === `Basic ${btoa('x:gh-token-1')}`
        ? HttpResponse.json({ token: 'pull-token-9' })
        : HttpResponse.json({ token: 'pull-token-0' });
    }),
  );

  const answer = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0', 'gh-token-1');

  expect(answer).toStrictEqual({ digest: `sha256:${'6'.repeat(64)}` });
  expect(realmAuthorizations).toStrictEqual([`Basic ${btoa('x:gh-token-1')}`]);
});

test("it never sends the GitHub token to another registry's realm", async () => {
  const ctx = setupTest();
  const realmAuthorizations: (string | null)[] = [];

  network.use(
    http.head('https://registry-1.docker.io/v2/example/builder/manifests/2.30.0', (info) =>
      info.request.headers.get('authorization') === 'Bearer pull-token-8'
        ? new HttpResponse(null, {
            status: 200,
            headers: { 'docker-content-digest': `sha256:${'7'.repeat(64)}` },
          })
        : new HttpResponse(null, {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:example/builder:pull"',
            },
          }),
    ),
    http.get('https://auth.docker.io/token', (info) => {
      realmAuthorizations.push(info.request.headers.get('authorization'));

      return HttpResponse.json({ token: 'pull-token-8' });
    }),
  );

  const answer = await ctx.read('example/builder', '2.30.0', 'gh-token-1');

  expect(answer).toStrictEqual({ digest: `sha256:${'7'.repeat(64)}` });
  expect(realmAuthorizations).toStrictEqual([null]);
});

test("it never pays for a pull token with the GitHub token when another registry names ghcr.io's realm", async () => {
  const ctx = setupTest();
  const realmAuthorizations: (string | null)[] = [];

  network.use(
    http.head(
      'https://registry.example/v2/image/manifests/1.0.0',
      () =>
        new HttpResponse(null, {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:zgeoff/atc-gateway:pull"',
          },
        }),
    ),
    http.get('https://ghcr.io/token', (info) => {
      realmAuthorizations.push(info.request.headers.get('authorization'));

      return new HttpResponse(null, { status: 401 });
    }),
  );

  const answer = await ctx.read('registry.example/image', '1.0.0', 'gh-token-1');

  expect(answer).toStrictEqual({ error: 'the token realm answered 401' });
  expect(realmAuthorizations).toStrictEqual([null]);
  expect(ctx.clock.delays).toStrictEqual([]);
});

test('it never sends the GitHub token to a ghcr.io realm over plain HTTP', async () => {
  const ctx = setupTest();
  const realmAuthorizations: (string | null)[] = [];

  network.use(
    http.head(
      'https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0',
      () =>
        new HttpResponse(null, {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="http://ghcr.io/token",service="ghcr.io",scope="repository:zgeoff/atc-gateway:pull"',
          },
        }),
    ),
    http.get('http://ghcr.io/token', (info) => {
      realmAuthorizations.push(info.request.headers.get('authorization'));

      return new HttpResponse(null, { status: 401 });
    }),
  );

  const answer = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0', 'gh-token-1');

  expect(answer).toStrictEqual({ error: 'the token realm answered 401' });
  expect(realmAuthorizations).toStrictEqual([null]);
});

test('it says the credential cannot read a manifest the registry refuses with its token', async () => {
  const ctx = setupTest();

  network.use(
    http.head(
      'https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0',
      () => new HttpResponse(null, { status: 403 }),
    ),
  );

  const answer = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0', 'gh-token-1');

  expect(answer).toStrictEqual({
    error: 'the registry answered 403: the credential cannot read it',
  });
});

test("it asks Docker Hub's library namespace for an official image", async () => {
  const ctx = setupTest();

  network.use(
    http.head(
      'https://registry-1.docker.io/v2/library/alpine/manifests/3.20',
      () =>
        new HttpResponse(null, {
          status: 200,
          headers: { 'docker-content-digest': `sha256:${'5'.repeat(64)}` },
        }),
    ),
  );

  const answer = await ctx.read('alpine', '3.20');

  expect(answer).toStrictEqual({ digest: `sha256:${'5'.repeat(64)}` });
});

test('it answers with the last failure when every try fails', async () => {
  const ctx = setupTest();

  const unavailable = makeAnswerQueue([
    new HttpResponse(null, { status: 503 }),
    new HttpResponse(null, { status: 503 }),
    new HttpResponse(null, { status: 503 }),
    new HttpResponse(null, { status: 502 }),
  ]);

  network.use(http.head('https://gcr.io/v2/distroless/cc/manifests/nonroot', unavailable));

  const answer = await ctx.read('gcr.io/distroless/cc', 'nonroot');

  expect(answer).toStrictEqual({ error: 'the registry answered 502' });
  expect(ctx.clock.delays).toStrictEqual([10_000, 30_000, 60_000]);

  expect(ctx.errors).toStrictEqual([
    'reading the manifest of gcr.io/distroless/cc:nonroot failed (the registry answered 503); try 2 of 4 in 10 s\n',
    'reading the manifest of gcr.io/distroless/cc:nonroot failed (the registry answered 503); try 3 of 4 in 30 s\n',
    'reading the manifest of gcr.io/distroless/cc:nonroot failed (the registry answered 503); try 4 of 4 in 60 s\n',
  ]);
});

test('it answers with the error when it cannot reach the registry', async () => {
  const ctx = setupTest();

  const answer = await ctx.read('127.0.0.1:1/zgeoff/backup', '1.0.0');

  expect(answer).toStrictEqual({ error: expect.toSatisfy((text: string) => text !== '') });
  expect(ctx.clock.delays).toStrictEqual([10_000, 30_000, 60_000]);
});

test.each([
  [502, 'the registry answered 502'],
  [429, 'the registry answered 429'],
])(
  'it reads the digest on a later try when the registry first answers %d',
  async (status, failure) => {
    const ctx = setupTest();

    const answer = makeAnswerQueue([
      new HttpResponse(null, { status }),
      new HttpResponse(null, {
        status: 200,
        headers: { 'docker-content-digest': `sha256:${'8'.repeat(64)}` },
      }),
    ]);

    network.use(http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', answer));

    const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

    expect(read).toStrictEqual({ digest: `sha256:${'8'.repeat(64)}` });
    expect(ctx.clock.delays).toStrictEqual([10_000]);

    expect(ctx.errors).toStrictEqual([
      `reading the manifest of ghcr.io/zgeoff/atc-gateway:2.27.0 failed (${failure}); try 2 of 4 in 10 s\n`,
    ]);
  },
);

test('it reads the digest on a later try when the registry drops the connection', async () => {
  const ctx = setupTest();

  const answer = makeAnswerQueue([
    HttpResponse.error(),
    new HttpResponse(null, {
      status: 200,
      headers: { 'docker-content-digest': `sha256:${'9'.repeat(64)}` },
    }),
  ]);

  network.use(http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', answer));

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ digest: `sha256:${'9'.repeat(64)}` });
  expect(ctx.clock.delays).toStrictEqual([10_000]);

  expect(ctx.errors).toStrictEqual([
    expect.toSatisfy(
      (text: string) =>
        text.startsWith('reading the manifest of ghcr.io/zgeoff/atc-gateway:2.27.0 failed (') &&
        text.endsWith('); try 2 of 4 in 10 s\n'),
    ),
  ]);
});

test('it takes a pull token on a later try when the token realm first answers 503', async () => {
  const ctx = setupTest();
  const authorizations: (string | null)[] = [];

  const challengeHeaders = {
    'www-authenticate':
      'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:zgeoff/atc-gateway:pull"',
  };

  const manifestAnswer = makeAnswerQueue([
    new HttpResponse(null, { status: 401, headers: challengeHeaders }),
    new HttpResponse(null, { status: 401, headers: challengeHeaders }),
    new HttpResponse(null, {
      status: 200,
      headers: { 'docker-content-digest': `sha256:${'b'.repeat(64)}` },
    }),
  ]);

  const realmAnswer = makeAnswerQueue([
    new HttpResponse(null, { status: 503 }),
    HttpResponse.json({ token: 'pull-token-5' }),
  ]);

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', (info) => {
      authorizations.push(info.request.headers.get('authorization'));

      return manifestAnswer();
    }),
    http.get('https://ghcr.io/token', realmAnswer),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0', 'gh-token-1');

  expect(read).toStrictEqual({ digest: `sha256:${'b'.repeat(64)}` });
  expect(authorizations).toStrictEqual([null, null, 'Bearer pull-token-5']);
  expect(ctx.clock.delays).toStrictEqual([10_000]);

  expect(ctx.errors).toStrictEqual([
    'reading the manifest of ghcr.io/zgeoff/atc-gateway:2.27.0 failed (the token realm answered 503); try 2 of 4 in 10 s\n',
  ]);
});

test('it takes a pull token on a later try when the token realm first drops the connection', async () => {
  const ctx = setupTest();

  const challenge = {
    status: 401,
    headers: { 'www-authenticate': 'Bearer realm="https://ghcr.io/token"' },
  };

  const manifestAnswer = makeAnswerQueue([
    new HttpResponse(null, challenge),
    new HttpResponse(null, challenge),
    new HttpResponse(null, {
      status: 200,
      headers: { 'docker-content-digest': `sha256:${'c'.repeat(64)}` },
    }),
  ]);

  const realmAnswer = makeAnswerQueue([
    HttpResponse.error(),
    HttpResponse.json({ token: 'pull-token-6' }),
  ]);

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', manifestAnswer),
    http.get('https://ghcr.io/token', realmAnswer),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ digest: `sha256:${'c'.repeat(64)}` });
  expect(ctx.clock.delays).toStrictEqual([10_000]);
});

test('it answers a refusal from the token realm at once when its body breaks off', async () => {
  const ctx = setupTest();

  const challenge = makeAnswerQueue([
    new HttpResponse(null, {
      status: 401,
      headers: { 'www-authenticate': 'Bearer realm="https://ghcr.io/token"' },
    }),
  ]);

  const broken = new ReadableStream({
    pull(controller) {
      controller.error(new Error('the body broke off'));
    },
  });

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', challenge),
    http.get('https://ghcr.io/token', () => new HttpResponse(broken, { status: 403 })),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ error: 'the token realm answered 403' });
  expect(ctx.clock.delays).toStrictEqual([]);
});

test('it answers at once for a registry whose URL does not parse', async () => {
  const ctx = setupTest();

  const read = await ctx.read('127.0.0.1:65536/zgeoff/backup', '1.0.0');

  expect(read).toStrictEqual({ error: expect.toSatisfy((text: string) => text !== '') });
  expect(ctx.clock.delays).toStrictEqual([]);
});

test('it takes a later try when the registry answers 503 to the request with the token', async () => {
  const ctx = setupTest();

  const challenge = {
    status: 401,
    headers: { 'www-authenticate': 'Bearer realm="https://ghcr.io/token"' },
  };

  const manifestAnswer = makeAnswerQueue([
    new HttpResponse(null, challenge),
    new HttpResponse(null, { status: 503 }),
    new HttpResponse(null, challenge),
    new HttpResponse(null, {
      status: 200,
      headers: { 'docker-content-digest': `sha256:${'d'.repeat(64)}` },
    }),
  ]);

  const realmAnswer = makeAnswerQueue([
    HttpResponse.json({ token: 'pull-token-6' }),
    HttpResponse.json({ token: 'pull-token-6' }),
  ]);

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', manifestAnswer),
    http.get('https://ghcr.io/token', realmAnswer),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ digest: `sha256:${'d'.repeat(64)}` });
  expect(ctx.clock.delays).toStrictEqual([10_000]);
});

test('it answers at once when the registry asks for a token without a Bearer realm', async () => {
  const ctx = setupTest();

  network.use(
    http.head(
      'https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0',
      () =>
        new HttpResponse(null, {
          status: 401,
          headers: { 'www-authenticate': 'Basic realm="ghcr.io"' },
        }),
    ),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ error: 'the registry answered 401 without a Bearer realm' });
  expect(ctx.clock.delays).toStrictEqual([]);
});

test('it answers at once when the token realm answers without a token', async () => {
  const ctx = setupTest();

  network.use(
    http.head(
      'https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0',
      () =>
        new HttpResponse(null, {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:zgeoff/atc-gateway:pull"',
          },
        }),
    ),
    http.get('https://ghcr.io/token', () => HttpResponse.json({})),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ error: 'the token realm answered without a token' });
  expect(ctx.clock.delays).toStrictEqual([]);
});

test.each([
  ['a body that is not JSON', 'https://ghcr.io/token', 'not json'],
  ['a realm that is no URL', 'not a url', '{}'],
])('it answers at once when the token realm gives %s', async (_, realm, body) => {
  const ctx = setupTest();

  const challenge = makeAnswerQueue([
    new HttpResponse(null, {
      status: 401,
      headers: { 'www-authenticate': `Bearer realm="${realm}"` },
    }),
  ]);

  network.use(
    http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', challenge),
    http.get('https://ghcr.io/token', () => new HttpResponse(body)),
  );

  const read = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(read).toStrictEqual({ error: expect.toSatisfy((text: string) => text !== '') });
  expect(ctx.clock.delays).toStrictEqual([]);
});

test.each([
  [404, { missing: true } as const],
  [403, { error: 'the registry answered 403: the credential cannot read it' }],
])('it answers a %d without another try', async (status, expected) => {
  const ctx = setupTest();
  const answerOnce = makeAnswerQueue([new HttpResponse(null, { status })]);

  network.use(http.head('https://ghcr.io/v2/zgeoff/atc-gateway/manifests/2.27.0', answerOnce));

  const answer = await ctx.read('ghcr.io/zgeoff/atc-gateway', '2.27.0');

  expect(answer).toStrictEqual(expected);
  expect(ctx.clock.delays).toStrictEqual([]);
});
