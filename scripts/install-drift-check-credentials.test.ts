import { expect, mock, test } from 'bun:test';
import { readdirSync, statSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { installDriftCheckCredentials } from './install-drift-check-credentials.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer, StubCall, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { createStubBashSsh } from './src/test-utils/create-stub-bash-ssh.ts';
import { createStubLoopbackSsh } from './src/test-utils/create-stub-loopback-ssh.ts';

// the host is the folder host/, and its secrets folder holds no file yet
async function setupTest() {
  const temp = createTempDir('install-drift-check-credentials-');
  const hostDirectory = join(temp.path, 'host');
  const secrets = join(hostDirectory, 'secrets');
  const directory = join(secrets, 'drift-check');

  await mkdir(secrets, { recursive: true });

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const answered: ((call: StubCall) => StubAnswer | undefined)[] = [];
  const stubDirectory = join(temp.path, 'bin');

  // runs the stand-in file at the folder's path in place of the program, never one from the PATH
  const runStub = (name: string): StubHandler => {
    const path = join(stubDirectory, name);
    const answerStub = buildRealProgramHandler([path], { PATH: '/usr/bin:/bin' });

    return (call) =>
      call.argv[0] === name
        ? answerStub({ ...call, argv: [path, ...call.argv.slice(1)] })
        : undefined;
  };

  const runner = buildStubRunner(
    (call) => answered.map((handler) => handler(call)).find((found) => found !== undefined),

    // an ssh stand-in that a test writes, and the host side of a local run in the real bash
    (call) => (call.argv[0] === 'ssh' ? runStub('ssh')(call) : undefined),
    buildRealProgramHandler(['bash'], { PATH: '/usr/bin:/bin' }),
  );

  const answer = (
    name: string,
    stub: Readonly<{
      answers: readonly Readonly<{
        args: readonly string[];
        stdout?: string;
        stderr?: string;
        exitCode?: number;
      }>[];
    }>,
  ) => {
    // an empty args list answers any call of the program
    answered.push((call) =>
      call.argv[0] === name
        ? stub.answers.find(
            (row) => row.args.length === 0 || Bun.deepEquals(row.args, call.argv.slice(1)),
          )
        : undefined,
    );
  };

  return {
    stubDirectory,
    hostDirectory,
    hostStubDirectory: join(temp.path, 'host-bin'),
    secrets,
    directory,
    file: join(directory, 'credentials'),
    answer,
    calls: () => runner.calls.map((call) => ({ name: call.argv[0], argv: call.argv.slice(1) })),
    readStdin: (name: string) => runner.calls.find((call) => call.argv[0] === name)?.stdin,
    env: {
      DRIFT_CHECK_CREDENTIALS_FILE: join(directory, 'credentials'),
      DRIFT_CHECK_SECRETS_MOUNT: '',
    },
    local: {
      DRIFT_CHECK_CREDENTIALS_FILE: join(directory, 'credentials'),
      DRIFT_CHECK_SECRETS_MOUNT: '',
      DRIFT_CHECK_HOST: 'local',
    },
    install: async (env: Readonly<Record<string, string>>) => {
      const exitCode = await installDriftCheckCredentials({
        env,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },
  };
}

test('it installs the credentials over ssh stdin in a directory it creates', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  ctx.answer('op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'],
        stdout: 's3://example-state?endpoint=state.example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'],
        stdout: 'example-key-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/secret-access-key'],
        stdout: 'example-secret=with-equals',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/pulumi-passphrase/credential'],
        stdout: 'example passphrase',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/cloudflare-read/credential'],
        stdout: 'example-cloudflare-token',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/client-id'],
        stdout: 'example-client-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/client-secret'],
        stdout: 'example-client-secret',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/tailnet'],
        stdout: 'example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/example-token',
      },
    ],
  });

  const result = await ctx.install(ctx.env);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `installed: ${ctx.file} (9 lines, mode 400)\n`,
    stderr: '',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'] },
    {
      name: 'op',
      argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/secret-access-key'],
    },
    {
      name: 'op',
      argv: ['read', '--no-newline', 'op://cloud-deploy/pulumi-passphrase/credential'],
    },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/cloudflare-read/credential'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/tailscale-read/client-id'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/tailscale-read/client-secret'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/tailscale-read/tailnet'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'] },
    {
      name: 'ssh',
      argv: [
        '-o',
        'BatchMode=yes',
        'root@100.69.47.33',
        String.raw`bash -c $'set -euo pipefail\nfile=$1\nif [ -n "$2" ] && ! mountpoint -q "$2"; then\n  echo "$2 is not a mount point; nothing changed" >&2\n  exit 1\nfi\numask 077\nmkdir -p "$(dirname "$file")"\ntmp=$(mktemp "$file.XXXXXX")\ntrap "rm -f \\"$tmp\\"" EXIT\ncat > "$tmp"\nchmod 0400 "$tmp"\nchown 0:0 "$tmp" 2>/dev/null || true\nmv -f "$tmp" "$file"\ntrap - EXIT\necho "installed: $file ($(wc -l < "$file") lines, mode $(stat -c %a "$file"))"' _ ${ctx.file} ''`,
      ],
    },
  ]);

  const written = await Bun.file(ctx.file).text();

  expect(written).toBe(
    'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test\nAWS_ACCESS_KEY_ID=example-key-id\nAWS_SECRET_ACCESS_KEY=example-secret=with-equals\nPULUMI_CONFIG_PASSPHRASE=example passphrase\nCLOUDFLARE_API_TOKEN=example-cloudflare-token\nTAILSCALE_OAUTH_CLIENT_ID=example-client-id\nTAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret\nTAILSCALE_TAILNET=example.test\nALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/example-token\n',
  );

  // no value is in any argv, and each reaches the host on ssh's stdin
  expect(ctx.calls().flatMap((call) => call.argv)).toSatisfyAll(
    (arg: string) =>
      !/example-state|example-key|example-secret|example passphrase|example-cloudflare|example-client|example\.test|example-token/u.test(
        arg,
      ),
  );

  expect(ctx.readStdin('ssh')).toBe(written);

  expect([statSync(ctx.directory).mode & 0o777, statSync(ctx.file).mode & 0o777]).toStrictEqual([
    0o700, 0o400,
  ]);
});

test('it replaces a credentials file it installed before from the named vault', async () => {
  const ctx = await setupTest();

  ctx.answer('op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://staging/r2-pulumi-state-read/backend-url'],
        stdout: 's3://example-state?endpoint=state.example.test',
      },
      {
        args: ['read', '--no-newline', 'op://staging/r2-pulumi-state-read/access-key-id'],
        stdout: 'new-key-id',
      },
      {
        args: ['read', '--no-newline', 'op://staging/r2-pulumi-state-read/secret-access-key'],
        stdout: 'new-secret',
      },
      {
        args: ['read', '--no-newline', 'op://staging-deploy/pulumi-passphrase/credential'],
        stdout: 'new-passphrase',
      },
      {
        args: ['read', '--no-newline', 'op://staging/cloudflare-read/credential'],
        stdout: 'new-cloudflare-token',
      },
      {
        args: ['read', '--no-newline', 'op://staging/tailscale-read/client-id'],
        stdout: 'new-client-id',
      },
      {
        args: ['read', '--no-newline', 'op://staging/tailscale-read/client-secret'],
        stdout: 'new-client-secret',
      },
      {
        args: ['read', '--no-newline', 'op://staging/tailscale-read/tailnet'],
        stdout: 'example.test',
      },
      {
        args: ['read', '--no-newline', 'op://staging-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/2/new-token',
      },
    ],
  });

  await mkdir(ctx.directory);
  await writeFile(ctx.file, 'AWS_ACCESS_KEY_ID=old-key-id\n');
  await chmod(ctx.file, 0o400);

  const result = await ctx.install({
    ...ctx.local,
    DRIFT_CHECK_VAULT: 'staging',
    DRIFT_CHECK_DEPLOY_VAULT: 'staging-deploy',
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `installed: ${ctx.file} (9 lines, mode 400)\n`,
    stderr: '',
  });

  const written = await Bun.file(ctx.file).text();

  expect(written).toBe(
    'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test\nAWS_ACCESS_KEY_ID=new-key-id\nAWS_SECRET_ACCESS_KEY=new-secret\nPULUMI_CONFIG_PASSPHRASE=new-passphrase\nCLOUDFLARE_API_TOKEN=new-cloudflare-token\nTAILSCALE_OAUTH_CLIENT_ID=new-client-id\nTAILSCALE_OAUTH_CLIENT_SECRET=new-client-secret\nTAILSCALE_TAILNET=example.test\nALERT_WEBHOOK_URL=https://discord.example/api/webhooks/2/new-token\n',
  );

  expect(readdirSync(ctx.directory)).toStrictEqual(['credentials']);
});

test('it stops with exit 1 and changes nothing when a value holds a line break', async () => {
  const ctx = await setupTest();

  ctx.answer('op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'],
        stdout: 's3://example-state?endpoint=state.example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'],
        stdout: 'example-key-id\nAWS_REGION=elsewhere',
      },
    ],
  });

  const result = await ctx.install(ctx.local);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'the value at op://cloud/r2-pulumi-state-read/access-key-id is empty or holds a line break; nothing changed\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'] },
  ]);

  expect(readdirSync(ctx.secrets)).toStrictEqual([]);
});

test('it stops with exit 1 and changes nothing when a value ends with a line break', async () => {
  const ctx = await setupTest();

  ctx.answer('op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'],
        stdout: 's3://example-state?endpoint=state.example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'],
        stdout: 'example-key-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/secret-access-key'],
        stdout: 'example-secret',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/pulumi-passphrase/credential'],
        stdout: 'example-passphrase\n',
      },
    ],
  });

  const result = await ctx.install(ctx.local);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'the value at op://cloud-deploy/pulumi-passphrase/credential is empty or holds a line break; nothing changed\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'] },
    {
      name: 'op',
      argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/secret-access-key'],
    },
    {
      name: 'op',
      argv: ['read', '--no-newline', 'op://cloud-deploy/pulumi-passphrase/credential'],
    },
  ]);

  expect(readdirSync(ctx.secrets)).toStrictEqual([]);
});

test('it stops with exit 1 and changes nothing when a value is empty', async () => {
  const ctx = await setupTest();

  ctx.answer('op', {
    answers: [
      { args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'], stdout: '' },
    ],
  });

  const result = await ctx.install(ctx.local);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'the value at op://cloud/r2-pulumi-state-read/backend-url is empty or holds a line break; nothing changed\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'] },
  ]);

  expect(readdirSync(ctx.secrets)).toStrictEqual([]);
});

test('it stops with op exit 1 and changes nothing when an item is missing', async () => {
  const ctx = await setupTest();

  ctx.answer('op', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud/r2-pulumi-state-read/backend-url: could not get item cloud/r2-pulumi-state-read: "r2-pulumi-state-read" isn\'t an item in the "cloud" vault.\n',
      },
    ],
  });

  const result = await ctx.install(ctx.local);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud/r2-pulumi-state-read/backend-url: could not get item cloud/r2-pulumi-state-read: "r2-pulumi-state-read" isn\'t an item in the "cloud" vault.\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'] },
  ]);

  expect(readdirSync(ctx.secrets)).toStrictEqual([]);
});

test('it refuses and writes nothing when the secrets directory is not a mount point', async () => {
  const ctx = await setupTest();

  ctx.answer('op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'],
        stdout: 's3://example-state?endpoint=state.example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'],
        stdout: 'example-key-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/secret-access-key'],
        stdout: 'example-secret',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/pulumi-passphrase/credential'],
        stdout: 'example-passphrase',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/cloudflare-read/credential'],
        stdout: 'example-cloudflare-token',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/client-id'],
        stdout: 'example-client-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/client-secret'],
        stdout: 'example-client-secret',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/tailnet'],
        stdout: 'example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/example-token',
      },
    ],
  });

  const result = await ctx.install({ ...ctx.local, DRIFT_CHECK_SECRETS_MOUNT: ctx.secrets });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `${ctx.secrets} is not a mount point; nothing changed\n`,
  });

  expect(readdirSync(ctx.secrets)).toStrictEqual([]);
});

test('it fails with ssh exit 255 and changes nothing when the host refuses the connection', async () => {
  const ctx = await setupTest();

  createStubLoopbackSsh(ctx.stubDirectory);

  ctx.answer('op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/backend-url'],
        stdout: 's3://example-state?endpoint=state.example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/access-key-id'],
        stdout: 'example-key-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/r2-pulumi-state-read/secret-access-key'],
        stdout: 'example-secret',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/pulumi-passphrase/credential'],
        stdout: 'example-passphrase',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/cloudflare-read/credential'],
        stdout: 'example-cloudflare-token',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/client-id'],
        stdout: 'example-client-id',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/client-secret'],
        stdout: 'example-client-secret',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/tailscale-read/tailnet'],
        stdout: 'example.test',
      },
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/example-token',
      },
    ],
  });

  const result = await ctx.install({ ...ctx.env, DRIFT_CHECK_HOST: 'ssh://root@127.0.0.1:1' });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
  });

  expect(ctx.calls().map((call) => `${call.name} ${call.argv[2]}`)).toStrictEqual([
    'op op://cloud/r2-pulumi-state-read/backend-url',
    'op op://cloud/r2-pulumi-state-read/access-key-id',
    'op op://cloud/r2-pulumi-state-read/secret-access-key',
    'op op://cloud-deploy/pulumi-passphrase/credential',
    'op op://cloud/cloudflare-read/credential',
    'op op://cloud/tailscale-read/client-id',
    'op op://cloud/tailscale-read/client-secret',
    'op op://cloud/tailscale-read/tailnet',
    'op op://cloud-deploy/alert-webhook/credential',
    'ssh ssh://root@127.0.0.1:1',
  ]);

  expect(readdirSync(ctx.secrets)).toStrictEqual([]);
});

test('it asks for the default host, file and mount when the environment names none', async () => {
  const ctx = await setupTest();

  ctx.answer('op', { answers: [{ args: [], stdout: 'example-value' }] });
  ctx.answer('ssh', { answers: [{ args: [] }] });

  const result = await ctx.install({});

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(ctx.calls().at(-1)?.argv).toStrictEqual([
    '-o',
    'BatchMode=yes',
    'root@100.69.47.33',
    expect.toEndWith(
      ' _ /var/lib/tank-cloud/host-secrets/drift-check/credentials /var/lib/tank-cloud/host-secrets',
    ),
  ]);
});
