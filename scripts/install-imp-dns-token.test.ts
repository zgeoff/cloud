import { expect, test } from 'bun:test';
import { chmodSync, readdirSync, statSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { registerTestCleanup } from '@zgeoff/testing';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubBashSsh } from './src/test-utils/create-stub-bash-ssh.ts';
import { createStubLoopbackSsh } from './src/test-utils/create-stub-loopback-ssh.ts';
import { writeFileModesScript } from './src/test-utils/write-file-modes-script.ts';

// the host is the folder host/, and its secrets folder holds no file yet
async function setupTest() {
  const temp = createTempDir('install-imp-dns-token-');
  const hostDirectory = join(temp.path, 'host');
  const secrets = join(hostDirectory, 'secrets');
  const envFile = join(secrets, 'imp-host.env');
  const tokenFile = join(secrets, 'dns-api-token');
  const modeBound = join(temp.path, 'run.sh');
  const installer = join(import.meta.dir, 'install-imp-dns-token.sh');

  await mkdir(secrets, { recursive: true });

  // for a case that a file mode refuses, which must bind a run as root too
  const modeBoundCommands = await writeFileModesScript(modeBound, installer);

  const env = { IMP_ENV_FILE: envFile, IMP_DNS_TOKEN_FILE: tokenFile, IMP_SECRETS_MOUNT: '' };

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: installer,
    modeBound,
    modeBoundCommands,
    hostDirectory,
    hostStubDirectory: join(temp.path, 'host-bin'),
    secrets,
    envFile,
    tokenFile,

    // what the script runs, and its host side too when it runs here
    commands: [
      'bash',
      'dirname',
      'jq',
      'bash',
      'chmod',
      'chown',
      'grep',
      'mktemp',
      'mountpoint',
      'mv',
      'rm',
      'stat',
    ],
    env,
    local: { ...env, IMP_HOST: 'local' },
  };
}

test('it installs the token over ssh stdin and keeps the other env lines', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'cf_test_TOKEN-0123456789abcdefghij',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@example.net',
      },
    ],
  });

  await writeFile(
    ctx.envFile,
    'IMP_FOO=bar\nIMP_ACME_EMAIL=old@example.net\nIMP_DNS_API_TOKEN=old-token\nIMP_OTHER=1\n',
  );

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `installed: token file ${ctx.tokenFile} (34 bytes, mode 400); ${ctx.envFile} has 1 email line, 0 token lines, mode 400\n`,
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'] },
    {
      name: 'ssh',
      argv: [
        '-o',
        'BatchMode=yes',
        'root@100.69.47.33',
        String.raw`bash -c $'set -euo pipefail\nenv_file=$1\ntoken_file=$2\nif [ -n "$3" ] && ! mountpoint -q "$3"; then\n  echo "$3 is not a mount point; nothing changed" >&2\n  exit 1\nfi\nIFS= read -r token\nIFS= read -r email\numask 077\ntmp_token=$(mktemp "$token_file.XXXXXX")\ntmp_env=$(mktemp "$env_file.XXXXXX")\ntrap "rm -f \\"$tmp_token\\" \\"$tmp_env\\"" EXIT\nprintf "%s" "$token" > "$tmp_token"\n{ grep -vE "^(IMP_DNS_API_TOKEN|IMP_ACME_EMAIL)=" "$env_file" || true; printf "IMP_ACME_EMAIL=%s\\n" "$email"; } > "$tmp_env"\nunset token email\nchmod 0400 "$tmp_token" "$tmp_env"\nchown 0:0 "$tmp_token" "$tmp_env" 2>/dev/null || true\nmv -f "$tmp_token" "$token_file"\nmv -f "$tmp_env" "$env_file"\ntrap - EXIT\necho "installed: token file $token_file ($(stat -c %s "$token_file") bytes, mode $(stat -c %a "$token_file")); $env_file has $(grep -c "^IMP_ACME_EMAIL=" "$env_file") email line, $(grep -c "^IMP_DNS_API_TOKEN=" "$env_file") token lines, mode $(stat -c %a "$env_file")"' _ ${ctx.envFile} ${ctx.tokenFile} ''`,
      ],
    },
  ]);

  const token = await Bun.file(ctx.tokenFile).text();

  expect(token).toBe('cf_test_TOKEN-0123456789abcdefghij');

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_FOO=bar\nIMP_OTHER=1\nIMP_ACME_EMAIL=acme@example.net\n');

  expect(
    readdirSync(ctx.secrets)
      .toSorted()
      .map((name) => [name, statSync(join(ctx.secrets, name)).mode & 0o777]),
  ).toStrictEqual([
    ['dns-api-token', 0o400],
    ['imp-host.env', 0o400],
  ]);
});

test('it installs here in local mode from the named references', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://staging/dns/token'],
        stdout: 'cf_test_TOKEN-0123456789abcdefghij',
      },
      { args: ['read', '--no-newline', 'op://staging/dns/email'], stdout: 'acme@example.net' },
    ],
  });

  await writeFile(ctx.envFile, 'IMP_FOO=bar\n');

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      ...ctx.local,
      IMP_DNS_TOKEN_REF: 'op://staging/dns/token',
      IMP_ACME_EMAIL_REF: 'op://staging/dns/email',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `installed: token file ${ctx.tokenFile} (34 bytes, mode 400); ${ctx.envFile} has 1 email line, 0 token lines, mode 400\n`,
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://staging/dns/token'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://staging/dns/email'] },
  ]);

  const token = await Bun.file(ctx.tokenFile).text();

  expect(token).toBe('cf_test_TOKEN-0123456789abcdefghij');

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_FOO=bar\nIMP_ACME_EMAIL=acme@example.net\n');

  expect(
    readdirSync(ctx.secrets)
      .toSorted()
      .map((name) => [name, statSync(join(ctx.secrets, name)).mode & 0o777]),
  ).toStrictEqual([
    ['dns-api-token', 0o400],
    ['imp-host.env', 0o400],
  ]);
});

test('it replaces a token file it installed before', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'cf_test_TOKEN-rotated-0123456789abc',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@example.net',
      },
    ],
  });

  await writeFile(ctx.tokenFile, 'cf_test_TOKEN-0123456789abcdefghij');
  await writeFile(ctx.envFile, 'IMP_ACME_EMAIL=acme@example.net\n');
  await chmod(ctx.tokenFile, 0o400);
  await chmod(ctx.envFile, 0o400);

  const result = await runBashScript({ ...ctx, args: [], env: ctx.local });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `installed: token file ${ctx.tokenFile} (35 bytes, mode 400); ${ctx.envFile} has 1 email line, 0 token lines, mode 400\n`,
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'] },
  ]);

  const token = await Bun.file(ctx.tokenFile).text();

  expect(token).toBe('cf_test_TOKEN-rotated-0123456789abc');

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_ACME_EMAIL=acme@example.net\n');

  expect(
    readdirSync(ctx.secrets)
      .toSorted()
      .map((name) => [name, statSync(join(ctx.secrets, name)).mode & 0o777]),
  ).toStrictEqual([
    ['dns-api-token', 0o400],
    ['imp-host.env', 0o400],
  ]);
});

test('it writes an env file with only the email line when none is there', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'cf_test_TOKEN-0123456789abcdefghij',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@example.net',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: ctx.local });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `installed: token file ${ctx.tokenFile} (34 bytes, mode 400); ${ctx.envFile} has 1 email line, 0 token lines, mode 400\n`,
    stderr: `grep: ${ctx.envFile}: No such file or directory\n`,
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'] },
  ]);

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_ACME_EMAIL=acme@example.net\n');

  expect(
    readdirSync(ctx.secrets)
      .toSorted()
      .map((name) => [name, statSync(join(ctx.secrets, name)).mode & 0o777]),
  ).toStrictEqual([
    ['dns-api-token', 0o400],
    ['imp-host.env', 0o400],
  ]);
});

test('it stops with exit 1 and changes nothing when the token does not look like a Cloudflare token', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'not a token: has spaces',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@example.net',
      },
    ],
  });

  await writeFile(ctx.envFile, 'IMP_FOO=bar\n');

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'the value at op://cloud/imp-dns-cloudflare/credential does not look like a Cloudflare API token; nothing changed\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
  ]);

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_FOO=bar\n');
  expect(readdirSync(ctx.secrets)).toStrictEqual(['imp-host.env']);
});

test('it stops with exit 1 and changes nothing when the email does not look like an email', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'cf_test_TOKEN-0123456789abcdefghij',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@localhost',
      },
    ],
  });

  await writeFile(ctx.envFile, 'IMP_FOO=bar\n');

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'the value at op://cloud/imp-dns-cloudflare/acme-email does not look like an email address; nothing changed\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'] },
  ]);

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_FOO=bar\n');
  expect(readdirSync(ctx.secrets)).toStrictEqual(['imp-host.env']);
});

test('it stops with op exit 1 and changes nothing when the token item is missing', async () => {
  const ctx = await setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud/imp-dns-cloudflare/credential: could not get item cloud/imp-dns-cloudflare: "imp-dns-cloudflare" isn\'t an item in the "cloud" vault.\n',
      },
    ],
  });

  await writeFile(ctx.envFile, 'IMP_FOO=bar\n');

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud/imp-dns-cloudflare/credential: could not get item cloud/imp-dns-cloudflare: "imp-dns-cloudflare" isn\'t an item in the "cloud" vault.\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
  ]);

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_FOO=bar\n');
  expect(readdirSync(ctx.secrets)).toStrictEqual(['imp-host.env']);
});

test.skipIf(
  process.getuid?.() === 0 && Bun.which('setpriv') === null && process.env['CI'] === undefined,
)(
  'it fails with exit 1 and leaves both files when the host may not write the secrets directory',
  async () => {
    const ctx = await setupTest();

    createStubBin(ctx.stubDirectory, 'op', {
      answers: [
        {
          args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
          stdout: 'cf_test_TOKEN-0123456789abcdefghij',
        },
        {
          args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
          stdout: 'acme@example.net',
        },
      ],
    });

    await writeFile(ctx.tokenFile, 'cf_test_TOKEN-old-0123456789abcdefg');
    await writeFile(ctx.envFile, 'IMP_FOO=bar\n');
    await chmod(ctx.secrets, 0o500);

    // the kit's cleanups run last first, so this one runs before the temp folder's removal
    registerTestCleanup(() => {
      chmodSync(ctx.secrets, 0o700);
    });

    const result = await runBashScript({
      ...ctx,
      args: [],
      env: ctx.local,
      script: ctx.modeBound,
      commands: ['bash', 'dirname', 'jq', ...ctx.commands, ...ctx.modeBoundCommands],
    });

    // uutils mktemp names the file it tried, whose suffix is random
    const stderr = result.stderr.replace(/\.[A-Za-z0-9]{6}"$/mu, '.<random>"');

    expect({ ...result, stderr }).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr: expect.toBeOneOf([
        // GNU coreutils mktemp
        `mktemp: failed to create file via template '${ctx.tokenFile}.XXXXXX': Permission denied\n`,

        // uutils coreutils mktemp 0.10.0
        `mktemp: Permission denied (os error 13) at path "${ctx.tokenFile}.<random>"\n`,
      ]),
    });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
    ).toStrictEqual([
      { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
      { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'] },
    ]);

    const token = await Bun.file(ctx.tokenFile).text();

    expect(token).toBe('cf_test_TOKEN-old-0123456789abcdefg');

    const envText = await Bun.file(ctx.envFile).text();

    expect(envText).toBe('IMP_FOO=bar\n');
    expect(readdirSync(ctx.secrets).toSorted()).toStrictEqual(['dns-api-token', 'imp-host.env']);
  },
);

test('it refuses and writes nothing when the secrets directory is not a mount point', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'cf_test_TOKEN-0123456789abcdefghij',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@example.net',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.local, IMP_SECRETS_MOUNT: ctx.secrets },
  });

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

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'],
        stdout: 'cf_test_TOKEN-0123456789abcdefghij',
      },
      {
        args: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'],
        stdout: 'acme@example.net',
      },
    ],
  });

  await writeFile(ctx.envFile, 'IMP_FOO=bar\n');

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, IMP_HOST: 'ssh://root@127.0.0.1:1' },
  });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/credential'] },
    { name: 'op', argv: ['read', '--no-newline', 'op://cloud/imp-dns-cloudflare/acme-email'] },
    {
      name: 'ssh',
      argv: [
        '-o',
        'BatchMode=yes',
        'ssh://root@127.0.0.1:1',
        String.raw`bash -c $'set -euo pipefail\nenv_file=$1\ntoken_file=$2\nif [ -n "$3" ] && ! mountpoint -q "$3"; then\n  echo "$3 is not a mount point; nothing changed" >&2\n  exit 1\nfi\nIFS= read -r token\nIFS= read -r email\numask 077\ntmp_token=$(mktemp "$token_file.XXXXXX")\ntmp_env=$(mktemp "$env_file.XXXXXX")\ntrap "rm -f \\"$tmp_token\\" \\"$tmp_env\\"" EXIT\nprintf "%s" "$token" > "$tmp_token"\n{ grep -vE "^(IMP_DNS_API_TOKEN|IMP_ACME_EMAIL)=" "$env_file" || true; printf "IMP_ACME_EMAIL=%s\\n" "$email"; } > "$tmp_env"\nunset token email\nchmod 0400 "$tmp_token" "$tmp_env"\nchown 0:0 "$tmp_token" "$tmp_env" 2>/dev/null || true\nmv -f "$tmp_token" "$token_file"\nmv -f "$tmp_env" "$env_file"\ntrap - EXIT\necho "installed: token file $token_file ($(stat -c %s "$token_file") bytes, mode $(stat -c %a "$token_file")); $env_file has $(grep -c "^IMP_ACME_EMAIL=" "$env_file") email line, $(grep -c "^IMP_DNS_API_TOKEN=" "$env_file") token lines, mode $(stat -c %a "$env_file")"' _ ${ctx.envFile} ${ctx.tokenFile} ''`,
      ],
    },
  ]);

  const envText = await Bun.file(ctx.envFile).text();

  expect(envText).toBe('IMP_FOO=bar\n');
  expect(readdirSync(ctx.secrets)).toStrictEqual(['imp-host.env']);
});
