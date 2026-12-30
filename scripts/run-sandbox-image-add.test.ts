import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { createImpClient } from '@impz/client';
import { createTempDir } from '@zgeoff/testing/fs';
import { runSandboxImageAdd } from './run-sandbox-image-add.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { startScriptsImpd } from './src/test-utils/start-scripts-impd.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const tokenPath = join(createTempDir('sandbox-mounted-').path, 'impd-token');

  return { printOut, printErr, tokenPath, impd: startScriptsImpd() };
}

test('it verifies the pre-staged model, adds only the three pinned release images, and never prints the token', async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, `${ctx.impd.token}\n`);

  const model = `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`;

  const manifest = {
    model,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  for (const ref of Object.values(manifest)) {
    ctx.impd.stubImage(ref, { digest: ref.slice(ref.indexOf('@') + 1) });
  }

  await ctx.impd.client.images.add({ name: 'nixie-model-guest-111111111111', ref: model });

  const seededRequests = ctx.impd.requests.length;

  const runner = buildStubRunner((call) =>
    call.argv.join(' ') === 'nixie sandbox-manifest'
      ? { stdout: JSON.stringify(manifest) }
      : undefined,
  );

  const connect = mock(createImpClient);

  // each line with the impd calls made before it, so the order of prints and adds shows
  const printed: (readonly [string, number])[] = [];

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: JSON.stringify({
        model,
        code: manifest.code.replace('@', ':0.7.2@'),
        computer: manifest.computer.replace('@', ':0.7.2@'),
        draw: manifest.draw.replace('@', ':0.7.2@'),
      }),
    },
    run: runner.run,
    createImpClient: connect,
    printOut: (text) => {
      printed.push([text, ctx.impd.calls.length]);
    },
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(0);
  expect(connect).toHaveBeenCalledExactlyOnceWith({ url: ctx.impd.url, token: ctx.impd.token });
  expect(runner.calls.map((call) => call.argv)).toStrictEqual([['nixie', 'sandbox-manifest']]);

  expect(ctx.impd.calls).toStrictEqual([
    'images/list',
    `images/add nixie-code-222222222222 ${manifest.code}`,
    `images/add nixie-computer-333333333333 ${manifest.computer}`,
    `images/add nixie-render-444444444444 ${manifest.draw}`,
    'images/list',
  ]);

  // every add, whatever its token: the calls above leave out one the impd refused
  const addTokens = ctx.impd.requests
    .slice(seededRequests)
    .filter((request) => request.path === '/rpc/images/add')
    .map((request) => request.authorization);

  expect(addTokens).toStrictEqual([
    `Bearer ${ctx.impd.token}`,
    `Bearer ${ctx.impd.token}`,
    `Bearer ${ctx.impd.token}`,
  ]);

  expect(printed).toStrictEqual([
    ['held nixie-model-guest-111111111111\n', 1],
    [`adding nixie-code-222222222222 from ${manifest.code}\n`, 1],
    ['added nixie-code-222222222222\n', 2],
    [`adding nixie-computer-333333333333 from ${manifest.computer}\n`, 2],
    ['added nixie-computer-333333333333\n', 3],
    [`adding nixie-render-444444444444 from ${manifest.draw}\n`, 3],
    ['added nixie-render-444444444444\n', 4],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test("it exits 1 and names the image, without impd's error text, when impd refuses an add", async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, ctx.impd.token);

  const model = `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`;

  const manifest = {
    model,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  ctx.impd.stubImage(model, { digest: `sha256:${'1'.repeat(64)}` });

  await ctx.impd.client.images.add({ name: 'nixie-model-guest-111111111111', ref: model });

  ctx.impd.fail('images/add', {
    code: 'FORBIDDEN',
    status: 403,
    message: 'token nixie may add only images whose ref starts with ghcr.io/zgeoff/nixie-',
  });

  const runner = buildStubRunner((call) =>
    call.argv.join(' ') === 'nixie sandbox-manifest'
      ? { stdout: JSON.stringify(manifest) }
      : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: JSON.stringify(manifest),
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.impd.calls).toStrictEqual([
    'images/list',
    `images/add nixie-code-222222222222 ${manifest.code}`,
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      `run-sandbox-image-add: impd did not add the image nixie-code-222222222222 from ${manifest.code}: impd request failed\n`,
    ],
  ]);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['held nixie-model-guest-111111111111\n'],
    [`adding nixie-code-222222222222 from ${manifest.code}\n`],
  ]);
});

test('it exits 1 with no add when impd holds a manifest name at another digest', async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, ctx.impd.token);
  await ctx.impd.seedImage('nixie-code-222222222222');

  const model = `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`;

  const manifest = {
    model,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  const runner = buildStubRunner((call) =>
    call.argv.join(' ') === 'nixie sandbox-manifest'
      ? { stdout: JSON.stringify(manifest) }
      : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: JSON.stringify(manifest),
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests.map((request) => request.path)).toStrictEqual(['/rpc/images/list']);
  expect(ctx.printOut).not.toHaveBeenCalled();

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: conflicting image in impd\n'],
  ]);
});

test("it exits 1 with no add, without impd's error text, when impd refuses to list its images", async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, ctx.impd.token);

  // oRPC 2's answer to a procedure that threw an undefined error (ORPCError#toJSON)
  ctx.impd.fail('images/list', {
    status: 500,
    body: {
      json: {
        defined: false,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
      },
    },
  });

  const model = `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`;

  const manifest = {
    model,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  const runner = buildStubRunner((call) =>
    call.argv.join(' ') === 'nixie sandbox-manifest'
      ? { stdout: JSON.stringify(manifest) }
      : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: JSON.stringify(manifest),
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.impd.requests.map((request) => [request.path, request.authorization])).toStrictEqual([
    ['/rpc/images/list', `Bearer ${ctx.impd.token}`],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: impd did not list its images: impd request failed\n'],
  ]);
});

test("it exits 1 with no impd call when the manifest holds a ref outside nixie's registry path", async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, ctx.impd.token);

  const model = `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`;

  const manifest = {
    model,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  const runner = buildStubRunner(() => ({
    stdout: JSON.stringify({
      ...manifest,
      code: `docker.io/library/nixie-code@sha256:${'2'.repeat(64)}`,
    }),
  }));

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: JSON.stringify(manifest),
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: invalid sandbox manifest or image pins\n'],
  ]);
});

test('it adds nothing if the model guest has not been staged', async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, ctx.impd.token);

  const model = `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`;

  const manifest = {
    model,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  const runner = buildStubRunner((call) =>
    call.argv.join(' ') === 'nixie sandbox-manifest'
      ? { stdout: JSON.stringify(manifest) }
      : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: JSON.stringify(manifest),
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.calls).toStrictEqual(['images/list']);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: pre-stage the pinned Bun model guest in impd first\n'],
  ]);
});

test('it fails before any command when the mounted token is missing', async () => {
  const ctx = setupTest();
  const runner = buildStubRunner();

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: '/nonexistent/impd-token',
      NIXIE_EXPECTED_SANDBOX_IMAGES: '{}',
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(runner.calls).toStrictEqual([]);
  expect(ctx.impd.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: cannot read the mounted impd token\n'],
  ]);
});

test('it keeps manifest diagnostics out of the Job logs', async () => {
  const ctx = setupTest();

  await Bun.write(ctx.tokenPath, ctx.impd.token);

  const runner = buildStubRunner(() => ({ exitCode: 1, stderr: ctx.impd.token }));

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: '{}',
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: cannot read the sandbox manifest\n'],
  ]);
});

test.each([
  { IMPD_URL: undefined },
  { IMPD_URL: '' },
  { NIXIE_IMPD_TOKEN_PATH: undefined },
  { NIXIE_IMPD_TOKEN_PATH: '' },
  { NIXIE_EXPECTED_SANDBOX_IMAGES: undefined },
  { NIXIE_EXPECTED_SANDBOX_IMAGES: '' },
])('it exits 2 before any command when the Job environment is %o', async (change) => {
  const ctx = setupTest();
  const runner = buildStubRunner();

  const exitCode = await runSandboxImageAdd({
    env: {
      IMPD_URL: ctx.impd.url,
      NIXIE_IMPD_TOKEN_PATH: ctx.tokenPath,
      NIXIE_EXPECTED_SANDBOX_IMAGES: '{}',
      ...change,
    },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(2);
  expect(runner.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: invalid sandbox Job environment\n'],
  ]);
});
