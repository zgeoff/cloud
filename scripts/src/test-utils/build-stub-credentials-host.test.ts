import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHostScript } from '../../read-host-script.ts';
import { runProcess } from '../../run-process.ts';
import { toShellArg } from '../../to-shell-arg.ts';
import { buildMockCredentialsHostScenario } from './build-mock-credentials-host-scenario.ts';
import { buildMockImpSecret } from './build-mock-imp-secret.ts';
import { buildStubCredentialsHost } from './build-stub-credentials-host.ts';
import { buildStubRunner } from './build-stub-runner.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'build-stub-credentials-host-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  return { directory, env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: directory } };
}

test('it saves the bearer as the real write script does', async () => {
  const ctx = await setupTest();
  const script = await readHostScript('write-atc-gateway-token.sh');

  const stdin = Buffer.concat([script, Buffer.from('fixture-bearer\n')]);

  const host = buildStubCredentialsHost(
    buildMockCredentialsHostScenario({ directory: ctx.directory, files: {} }),
  );

  const stub = buildStubRunner(host.answer);

  await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      `'bash' '-s' '--' ${toShellArg(ctx.directory)}`,
    ],
    { stdin },
  );

  await runProcess(['bash', '-s', '--', ctx.directory], { stdin, env: ctx.env });

  const real = await readFile(join(ctx.directory, 'gateway-token'), 'utf8');

  expect(host.files['gateway-token']).toStrictEqual({ content: real, mode: '400' });
});

test('it saves the App file and prints the same lines as the real install script with a minter that publishes', async () => {
  const ctx = await setupTest();
  const script = await readHostScript('install-atc-github-app.sh');

  const tokens = join(ctx.directory, 'tokens');

  // a systemctl whose start publishes a token by rename, as the minter does
  await mkdir(join(ctx.directory, 'bin'));
  await mkdir(tokens);

  await writeFile(
    join(ctx.directory, 'bin', 'systemctl'),
    `#!/usr/bin/env bash\ncase "$1" in\n  start) echo t > "${tokens}/.next" && mv -T "${tokens}/.next" "${tokens}/token" ;;\n  show) echo yes ;;\nesac\n`,
  );

  await chmod(join(ctx.directory, 'bin', 'systemctl'), 0o755);
  await writeFile(join(ctx.directory, 'bin', 'mountpoint'), '#!/usr/bin/env bash\n');
  await chmod(join(ctx.directory, 'bin', 'mountpoint'), 0o755);

  const stdin = Buffer.concat([script, Buffer.from('{"client_id":"Iv23fixture"}\n')]);

  const host = buildStubCredentialsHost(
    buildMockCredentialsHostScenario({ directory: ctx.directory, files: {} }),
  );

  const stub = buildStubRunner(host.answer);

  const stubbed = await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      `'bash' '-s' '--' ${toShellArg(ctx.directory)} '/run/atc-github-token'`,
    ],
    { stdin },
  );

  const real = await runProcess(['bash', '-s', '--', ctx.directory, tokens], {
    stdin,
    env: { ...ctx.env, PATH: `${join(ctx.directory, 'bin')}:${ctx.env.PATH}` },
  });

  const saved = await readFile(join(ctx.directory, 'github-app.json'), 'utf8');

  expect(host.files['github-app.json']).toStrictEqual({ content: saved, mode: '400' });
  expect(stubbed.stdout.toString()).toBe(real.stdout.toString());
});

test('it exits 120 for a missing saved token, as the real check script does', async () => {
  const ctx = await setupTest();
  const script = await readHostScript('check-atc-imp-token.sh');

  const host = buildStubCredentialsHost(
    buildMockCredentialsHostScenario({ directory: ctx.directory, files: {} }),
  );

  const stub = buildStubRunner(host.answer);

  const modelled = await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      `'bash' '-s' '--' ${toShellArg(ctx.directory)} '7070' 'podman' 'exec' '-e' 'IMP_TOKEN' '-e' 'IMP_URL' 'imp-host' 'impz'`,
    ],
    { stdin: script },
  );

  const cli = ['podman', 'exec', '-e', 'IMP_TOKEN', '-e', 'IMP_URL', 'imp-host', 'impz'];

  const real = await runProcess(['bash', '-s', '--', ctx.directory, '7070', ...cli], {
    stdin: script,
    env: ctx.env,
  });

  expect(modelled.exitCode).toBe(120);
  expect(real.exitCode).toBe(120);
});

test('it adds glm from the line on stdin and prints it with droppedGrants, as impz secrets add does', async () => {
  const host = buildStubCredentialsHost(buildMockCredentialsHostScenario({ secrets: [] }));
  const stub = buildStubRunner(host.answer);

  const result = await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      "'podman' 'exec' '-i' 'imp-host' 'impz' 'secrets' 'add' 'glm' '--kind' 'custom' '--hosts' 'api.z.ai' '--header' 'authorization' '--scheme' 'bearer'",
    ],
    { stdin: Buffer.from('zai_fixture_key\n') },
  );

  expect(host.secretValues).toStrictEqual({ glm: 'zai_fixture_key' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from(
      '{"name":"glm","kind":"static","rules":[{"host":"api.z.ai","header":"authorization","scheme":"bearer"}],"env":[],"imps":[],"createdAt":"2026-10-07T12:00:00.000Z","droppedGrants":0}\n',
    ),
    stderr: Buffer.from(''),
    timedOut: false,
  });
});

test('it mints atc-cloud into imp-token and impd’s tokens, with imp’s notice on stderr', async () => {
  const script = await readHostScript('mint-atc-imp-token.sh');

  const scenario = buildMockCredentialsHostScenario({
    tokens: [],
    files: {},
    minted: 'imp_fixture_minted_token\n',
  });

  const stub = buildStubRunner(buildStubCredentialsHost(scenario).answer);

  const result = await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      "'bash' '-s' '--' '/var/lib/atc-daemon-secrets' 'podman' 'exec' 'imp-host' 'impz'",
    ],
    { stdin: script },
  );

  expect(result.stderr.toString()).toBe(
    'impz: token atc-cloud made; impd shows its secret only this once\n',
  );

  expect(scenario.files).toStrictEqual({
    'imp-token': { content: 'imp_fixture_minted_token\n', mode: '400' },
  });

  expect(scenario.tokens).toPartiallyContain({
    name: 'atc-cloud',
    scope: 'manage',
    grantable: [
      'glm',
      'claude-setup-token',
      'github-imp-agents',
      'linear-imp-agents',
      'op-connect',
      'pepys-telemetry',
      'gh-read',
      'gh-build',
      'codex-chatgpt',
      'files-upload',
      'stickybeak',
    ],
  });
});

test('it fails the mint as impd does, writing no file, when a secret atc-cloud may grant is missing', async () => {
  const script = await readHostScript('mint-atc-imp-token.sh');

  const scenario = buildMockCredentialsHostScenario({
    secrets: [{ ...buildMockImpSecret() }],
    tokens: [],
    files: {},
  });

  const stub = buildStubRunner(buildStubCredentialsHost(scenario).answer);

  const result = await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      "'bash' '-s' '--' '/var/lib/atc-daemon-secrets' 'podman' 'exec' 'imp-host' 'impz'",
    ],
    { stdin: script },
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: Buffer.from(''),
    stderr: Buffer.from('impz: NOT_FOUND: secret claude-setup-token not found\n'),
    timedOut: false,
  });

  expect(scenario.files).toStrictEqual({});
  expect(scenario.tokens).toStrictEqual([]);
});

test('it answers whoami for the saved token with the whole identity on one line', async () => {
  const script = await readHostScript('check-atc-imp-token.sh');

  const scenario = buildMockCredentialsHostScenario({
    files: { 'imp-token': { content: 'imp_fixture_saved\n', mode: '400' } },
  });

  const stub = buildStubRunner(buildStubCredentialsHost(scenario).answer);

  const result = await stub.run(
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      'root@100.69.47.33',
      "'bash' '-s' '--' '/var/lib/atc-daemon-secrets' '7070' 'podman' 'exec' '-e' 'IMP_TOKEN' '-e' 'IMP_URL' 'imp-host' 'impz'",
    ],
    { stdin: script },
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from(
      '{"kind":"token","name":"atc-cloud","scope":"manage","imps":["harness-*"],"grantable":["glm","claude-setup-token","github-imp-agents","linear-imp-agents","op-connect","pepys-telemetry","gh-read","gh-build","codex-chatgpt","files-upload","stickybeak"],"imageRefPrefix":null,"grants":[{"scope":"manage","on":{"names":["harness-*"]}}]}\n',
    ),
    stderr: Buffer.from(''),
    timedOut: false,
  });
});

test('it fails podman exec as podman does when imp-host is stopped', async () => {
  const stub = buildStubRunner(
    buildStubCredentialsHost(buildMockCredentialsHostScenario({ stoppedAt: 'info' })).answer,
  );

  const result = await stub.run([
    'ssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    'root@100.69.47.33',
    "'podman' 'exec' 'imp-host' 'impz' 'info'",
  ]);

  expect(result).toStrictEqual({
    exitCode: 125,
    stdout: Buffer.from(''),
    stderr: Buffer.from(
      'Error: no container with name or ID "imp-host" found: no such container\n',
    ),
    timedOut: false,
  });
});

test('it stats the secrets directory and its files as stat -c prints them, and fails for a gone one', async () => {
  const stub = buildStubRunner(
    buildStubCredentialsHost(
      buildMockCredentialsHostScenario({
        files: { 'gateway-token': { content: 'fixture-bearer\n', mode: '400' } },
      }),
    ).answer,
  );

  const result = await stub.run([
    'ssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    'root@100.69.47.33',
    "'stat' '-c' '%n %U %a %s bytes' '/var/lib/atc-daemon-secrets' '/var/lib/atc-daemon-secrets/gateway-token' '/var/lib/atc-daemon-secrets/imp-token'",
  ]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: Buffer.from(
      '/var/lib/atc-daemon-secrets root 700 4096 bytes\n/var/lib/atc-daemon-secrets/gateway-token root 400 15 bytes\n',
    ),
    stderr: Buffer.from(
      "stat: cannot statx '/var/lib/atc-daemon-secrets/imp-token': No such file or directory\n",
    ),
    timedOut: false,
  });
});

test('it refuses a call to another host, or without BatchMode', async () => {
  const stub = buildStubRunner(buildStubCredentialsHost(buildMockCredentialsHostScenario()).answer);

  const other = await stub.run([
    'ssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    'root@elsewhere',
    "'true'",
  ]);

  const interactive = await stub.run([
    'ssh',
    '-o',
    'ConnectTimeout=15',
    'root@100.69.47.33',
    "'true'",
  ]);

  expect(other.exitCode).toBe(97);
  expect(interactive.exitCode).toBe(97);
});

test('it fails every call with ssh’s 255 when the host is unreachable', async () => {
  const stub = buildStubRunner(
    buildStubCredentialsHost(buildMockCredentialsHostScenario({ unreachable: true })).answer,
  );

  const result = await stub.run([
    'ssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    'root@100.69.47.33',
    "'true'",
  ]);

  expect(result.exitCode).toBe(255);

  expect(result.stderr.toString()).toBe(
    'ssh: connect to host 100.69.47.33 port 22: Connection refused\r\n',
  );
});
