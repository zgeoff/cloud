import { expect, mock, test } from 'bun:test';
import { createImpClient } from '@impz/client';
import { runSandboxImageAdd } from './run-sandbox-image-add.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { startScriptsImpd } from './src/test-utils/start-scripts-impd.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { printOut, printErr, impd: startScriptsImpd() };
}

test('it adds each manifest image that impd lacks, skips one it holds, and never prints the token', async () => {
  const ctx = setupTest();

  ctx.impd.stubImage(
    'ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
    { digest: 'sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff' },
  );

  ctx.impd.stubImage(
    'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
    { digest: 'sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa' },
  );

  await ctx.impd.client.images.add({
    name: 'nixie-fetch-77aa88bb99cc',
    ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
  });

  const seededRequests = ctx.impd.requests.length;

  const runner = buildStubRunner(
    (call) => (call.argv[0] === 'sops' ? { stdout: ctx.impd.token } : undefined),
    (call) =>
      call.argv.join(' ') === 'nixie sandbox-manifest'
        ? {
            stdout: JSON.stringify({
              conversation: {
                name: 'nixie-conversation-5c0ffee0aa11',
                ref: 'ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
              },
              fetch: {
                name: 'nixie-fetch-77aa88bb99cc',
                ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
              },
            }),
          }
        : undefined,
  );

  const connect = mock(createImpClient);

  // each line with the impd calls made before it, so the order of prints and adds shows
  const printed: (readonly [string, number])[] = [];

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
    run: runner.run,
    createImpClient: connect,
    printOut: (text) => {
      printed.push([text, ctx.impd.calls.length]);
    },
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(0);

  expect(connect).toHaveBeenCalledExactlyOnceWith({
    url: ctx.impd.url,
    token: ctx.impd.token,
  });

  expect(ctx.impd.calls).toStrictEqual([
    'images/list',
    'images/add nixie-conversation-5c0ffee0aa11 ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
  ]);

  // every add, whatever its token: the calls above leave out one the impd refused
  const adds = ctx.impd.requests
    .slice(seededRequests)
    .filter((request) => request.path === '/rpc/images/add')
    .map((request) => {
      const body: unknown = JSON.parse(request.body);

      return { authorization: request.authorization, body };
    });

  expect(adds).toStrictEqual([
    {
      authorization: `Bearer ${ctx.impd.token}`,
      body: {
        json: {
          name: 'nixie-conversation-5c0ffee0aa11',
          ref: 'ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
        },
      },
    },
  ]);

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([
    ['sops', 'decrypt', '--extract', '["impd_token"]', '/etc/nixie/secrets/secrets.yaml'],
    ['nixie', 'sandbox-manifest'],
  ]);

  expect(printed).toStrictEqual([
    ['held nixie-fetch-77aa88bb99cc\n', 1],
    [
      'adding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
      1,
    ],
    ['added nixie-conversation-5c0ffee0aa11\n', 2],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it exits 1 and names the image when impd refuses an add', async () => {
  const ctx = setupTest();

  ctx.impd.fail('images/add', {
    code: 'FORBIDDEN',
    status: 403,
    message: 'token nixie may add only images whose ref starts with ghcr.io/zgeoff/nixie-',
  });

  const runner = buildStubRunner(
    (call) => (call.argv[0] === 'sops' ? { stdout: `${ctx.impd.token}\n` } : undefined),
    (call) =>
      call.argv.join(' ') === 'nixie sandbox-manifest'
        ? {
            stdout: JSON.stringify({
              conversation: {
                name: 'nixie-conversation-5c0ffee0aa11',
                ref: 'ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
              },
              fetch: {
                name: 'nixie-fetch-77aa88bb99cc',
                ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
              },
            }),
          }
        : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.impd.calls).toStrictEqual([
    'images/list',
    'images/add nixie-conversation-5c0ffee0aa11 ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-add: impd did not add the image nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff: token nixie may add only images whose ref starts with ghcr.io/zgeoff/nixie-\n',
    ],
  ]);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      'adding nixie-conversation-5c0ffee0aa11 from ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff\n',
    ],
  ]);
});

test('it exits 1 with no add when impd holds a manifest name at another digest', async () => {
  const ctx = setupTest();

  await ctx.impd.seedImage('nixie-fetch-77aa88bb99cc');

  const runner = buildStubRunner(
    (call) => (call.argv[0] === 'sops' ? { stdout: ctx.impd.token } : undefined),
    (call) =>
      call.argv.join(' ') === 'nixie sandbox-manifest'
        ? {
            stdout: JSON.stringify({
              conversation: {
                name: 'nixie-conversation-5c0ffee0aa11',
                ref: 'ghcr.io/zgeoff/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
              },
              fetch: {
                name: 'nixie-fetch-77aa88bb99cc',
                ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
              },
            }),
          }
        : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests.map((request) => request.path)).toStrictEqual(['/rpc/images/list']);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'impd holds the image nixie-fetch-77aa88bb99cc at sha256:nixie-fetch-77aa88bb99cc from nixie-fetch-77aa88bb99cc:latest, not sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa\n',
    ],
  ]);
});

test('it exits 1 with no impd call when sops cannot read the token', async () => {
  const ctx = setupTest();

  // sops 3.x's answer to a file that no age identity it holds decrypts
  const runner = buildStubRunner((call) =>
    call.argv[0] === 'sops'
      ? { exitCode: 128, stderr: 'Failed to get the data key required to decrypt the SOPS file.\n' }
      : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-add: sops could not read impd_token (exit 128): Failed to get the data key required to decrypt the SOPS file.\n',
    ],
  ]);
});

test('it exits 1 with no add when impd refuses to list its images', async () => {
  const ctx = setupTest();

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

  const runner = buildStubRunner(
    (call) => (call.argv[0] === 'sops' ? { stdout: ctx.impd.token } : undefined),
    (call) =>
      call.argv.join(' ') === 'nixie sandbox-manifest'
        ? {
            stdout: JSON.stringify({
              fetch: {
                name: 'nixie-fetch-77aa88bb99cc',
                ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
              },
            }),
          }
        : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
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
    ['run-sandbox-image-add: impd did not list its images: Internal server error\n'],
  ]);
});

test('it exits 1 with no impd call when nixie cannot print its sandbox manifest', async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    (call) => (call.argv[0] === 'sops' ? { stdout: ctx.impd.token } : undefined),
    (call) =>
      call.argv.join(' ') === 'nixie sandbox-manifest'
        ? { exitCode: 1, stderr: 'nixie: the sandbox manifest is missing from this build\n' }
        : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'run-sandbox-image-add: nixie sandbox-manifest exited 1: nixie: the sandbox manifest is missing from this build\n',
    ],
  ]);
});

test("it exits 1 with no impd call when the manifest holds a ref outside nixie's registry path", async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    (call) => (call.argv[0] === 'sops' ? { stdout: ctx.impd.token } : undefined),
    (call) =>
      call.argv.join(' ') === 'nixie sandbox-manifest'
        ? {
            stdout: JSON.stringify({
              conversation: {
                name: 'nixie-conversation-5c0ffee0aa11',
                ref: 'docker.io/library/nixie-conversation@sha256:5c0ffee0aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff',
              },
            }),
          }
        : undefined,
  );

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: ctx.impd.url, NIXIE_SECRETS_FILE: '/etc/nixie/secrets/secrets.yaml' },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.impd.requests).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      "run-sandbox-image-add: nixie's sandbox manifest: ✖ Invalid string: must match pattern /^ghcr\\.io\\/zgeoff\\/nixie-[a-z0-9-]+@(?<digest>sha256:[0-9a-f]{64})$/u\n  → at conversation.ref\n",
    ],
  ]);
});

test('it exits 2 when the Job leaves out its environment', async () => {
  const ctx = setupTest();
  const runner = buildStubRunner();

  const exitCode = await runSandboxImageAdd({
    env: { IMPD_URL: 'https://impd.test' },
    run: runner.run,
    createImpClient,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(2);
  expect(runner.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['run-sandbox-image-add: IMPD_URL and NIXIE_SECRETS_FILE must be set\n'],
  ]);
});
