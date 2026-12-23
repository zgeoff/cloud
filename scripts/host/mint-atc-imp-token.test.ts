import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHostImpArgv } from '../imp-cli.ts';
import { runProcess } from '../run-process.ts';
import { createStubImpPodman } from '../src/test-utils/create-stub-imp-podman.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'mint-atc-imp-token-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const bin = join(directory, 'bin');
  const secrets = join(directory, 'secrets');

  await mkdir(bin);
  await mkdir(secrets);

  const script = await readFile(new URL('mint-atc-imp-token.sh', import.meta.url));

  const env = { PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`, HOME: directory };

  return { bin, secrets, script, env };
}

test('it mints atc-cloud straight into a root-only imp-token in one rename', async () => {
  const ctx = await setupTest();

  await createStubImpPodman(ctx.bin, {
    stdout: 'imp_fixture_minted_token\n',
    stderr: 'impz: token atc-cloud made; impd shows its secret only this once\n',
    exitCode: 0,
  });

  const result = await runProcess(['bash', '-s', '--', ctx.secrets, ...buildHostImpArgv([])], {
    stdin: ctx.script,
    env: ctx.env,
  });

  const files = await readdir(ctx.secrets);
  const token = await readFile(join(ctx.secrets, 'imp-token'), 'utf8');
  const status = await stat(join(ctx.secrets, 'imp-token'));

  expect(result.exitCode).toBe(0);
  expect(files).toStrictEqual(['imp-token']);

  expect({ content: token, mode: (status.mode & 0o777).toString(8) }).toStrictEqual({
    content: 'imp_fixture_minted_token\n',
    mode: '400',
  });
});

test.each([
  [
    'token new',
    2,
    '["podman","exec","imp-host","impz","token","new","atc-cloud","--scope","manage","--imps","harness-*","--grantable","glm,claude-setup-token,github-imp-agents,linear-imp-agents,op-connect,pepys-telemetry,gh-read,gh-build,codex-chatgpt"]',
  ],
  [
    'tokens create',
    0,
    '["podman","exec","imp-host","impz","tokens","create","atc-cloud","--scope","manage","--imps","harness-*","--grantable","glm,claude-setup-token,github-imp-agents,linear-imp-agents,op-connect,pepys-telemetry,gh-read,gh-build,codex-chatgpt","--human"]',
  ],
] as const)(
  'it runs impz %s once with atc-cloud’s limits, and passes imp’s notice through',
  async (_label, helpExitCode, mint) => {
    const ctx = await setupTest();

    await createStubImpPodman(ctx.bin, {
      stdout: 'imp_fixture_minted_token\n',
      stderr: 'impz: token atc-cloud made; impd shows its secret only this once\n',
      exitCode: 0,
      helpExitCode,
    });

    const result = await runProcess(['bash', '-s', '--', ctx.secrets, ...buildHostImpArgv([])], {
      stdin: ctx.script,
      env: ctx.env,
    });

    const calls = await readFile(join(ctx.bin, 'podman-calls'), 'utf8');

    expect(result.stdout.toString()).toBe('');

    expect(result.stderr.toString()).toBe(
      'impz: token atc-cloud made; impd shows its secret only this once\n',
    );

    const token = await readFile(join(ctx.secrets, 'imp-token'), 'utf8');

    expect(token).toBe('imp_fixture_minted_token\n');
    expect(calls).toBe(`["podman","exec","imp-host","impz","create","--help"]\n${mint}\n`);
  },
);

test.each([
  ['the mint prints more than one line', 'imp_fixture_minted_token\nsecond line\n', 0, 2],
  ['impz token new fails', '', 1, 2],
  ['impz tokens create prints JSON over lines', '{\n  "token": "imp_fixture"\n}\n', 0, 0],
  ['impz tokens create fails', '', 1, 0],
] as const)('it saves no token when %s', async (_label, stdout, exitCode, helpExitCode) => {
  const ctx = await setupTest();

  await createStubImpPodman(ctx.bin, { stdout, stderr: '', exitCode, helpExitCode });

  const result = await runProcess(['bash', '-s', '--', ctx.secrets, ...buildHostImpArgv([])], {
    stdin: ctx.script,
    env: ctx.env,
  });

  expect(result.exitCode).toBe(1);

  const files = await readdir(ctx.secrets);

  expect(files).toStrictEqual([]);
});

test('it stops with podman’s error, mints nothing and saves no token when imp-host is stopped', async () => {
  const ctx = await setupTest();

  await createStubImpPodman(ctx.bin, { stdout: '', stderr: '', exitCode: 0, helpExitCode: 125 });

  const result = await runProcess(['bash', '-s', '--', ctx.secrets, ...buildHostImpArgv([])], {
    stdin: ctx.script,
    env: ctx.env,
  });

  const calls = await readFile(join(ctx.bin, 'podman-calls'), 'utf8');
  const files = await readdir(ctx.secrets);

  expect(result).toStrictEqual({
    exitCode: 125,
    stdout: Buffer.from(''),
    stderr: Buffer.from(
      'Error: no container with name or ID "imp-host" found: no such container\n',
    ),
    timedOut: false,
  });

  expect(calls).toBe('["podman","exec","imp-host","impz","create","--help"]\n');
  expect(files).toStrictEqual([]);
});

test('it stops with a usage error and saves no token when no CLI argv follows the directory', async () => {
  const ctx = await setupTest();

  const result = await runProcess(['bash', '-s', '--', ctx.secrets], {
    stdin: ctx.script,
    env: ctx.env,
  });

  const files = await readdir(ctx.secrets);

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 2,
    stderr: 'usage: mint-atc-imp-token.sh <dir> <imp CLI argv>...\n',
  });

  expect(files).toStrictEqual([]);
});
