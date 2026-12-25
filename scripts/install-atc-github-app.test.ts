import { expect, test } from 'bun:test';
import { installATCGitHubApp } from './install-atc-github-app.ts';
import { loadATCCredentialsContext } from './load-atc-credentials-context.ts';
import { readHostScript } from './read-host-script.ts';
import type { Runner } from './run-process.ts';
import { buildMockCredentialsHostScenario } from './src/test-utils/build-mock-credentials-host-scenario.ts';
import { buildStubCredentialTools } from './src/test-utils/build-stub-credential-tools.ts';

interface SetupConfig {
  readonly run: Runner;
}

async function setupTest(config: SetupConfig) {
  const out: string[] = [];
  const err: string[] = [];

  const context = await loadATCCredentialsContext({
    run: config.run,

    // a token in the environment, so the context reads no settings file
    env: { OP_SERVICE_ACCOUNT_TOKEN: 'ops_fixture_env' },
    printOut: (text) => {
      out.push(text);
    },
    printErr: (text) => {
      err.push(text);
    },
  });

  const appScript = await readHostScript('install-atc-github-app.sh');

  return { context, out, err, appScript: appScript.toString() };
}

test('it sends the App file built from the 1Password item on stdin after the host script, and prints the host lines', async () => {
  const tools = buildStubCredentialTools({
    op: { vaults: { 'cloud-deploy': { 'zgeoff-agents-github-app': 'fixture-field' } } },
    atcKey: { installed: true, zaiKey: 'zai_fixture_key' },
    host: buildMockCredentialsHostScenario({ files: {} }),
  });

  const ctx = await setupTest({ run: tools.run });

  await installATCGitHubApp(ctx.context, { secrets: [], tokens: [], hasItem: true, hostFiles: [] });

  const appFile = JSON.stringify({
    client_id: 'fixture-field',
    installation_id: 'fixture-field',
    private_key: 'fixture-field',
  });

  expect(tools.calls.map((call) => [call.argv.join(' '), call.stdin])).toStrictEqual([
    ['op read --no-newline op://cloud-deploy/zgeoff-agents-github-app/client_id', ''],
    ['op read --no-newline op://cloud-deploy/zgeoff-agents-github-app/installation_id', ''],
    ['op read --no-newline op://cloud-deploy/zgeoff-agents-github-app/private_key', ''],
    [
      "ssh -o BatchMode=yes -o ConnectTimeout=15 root@100.69.47.33 'bash' '-s' '--' '/var/lib/atc-daemon-secrets' '/run/atc-github-token'",
      `${ctx.appScript}${appFile}\n`,
    ],
  ]);

  expect(tools.host.files).toStrictEqual({
    'github-app.json': { content: `${appFile}\n`, mode: '400' },
  });

  expect(ctx.out.join('')).toBe(
    '\n== 4/4 zgeoff-agents App: 1Password cloud-deploy/zgeoff-agents-github-app to root@100.69.47.33:/var/lib/atc-daemon-secrets/github-app.json, then a first read-only token\nwrote /var/lib/atc-daemon-secrets/github-app.json\nok: atc-github-token published a new token\n',
  );
});

test('it reads no 1Password field when the host holds the App file, and still mints', async () => {
  const tools = buildStubCredentialTools({
    op: { vaults: { 'cloud-deploy': {} } },
    atcKey: { installed: true, zaiKey: 'zai_fixture_key' },
    host: buildMockCredentialsHostScenario(),
  });

  const ctx = await setupTest({ run: tools.run });

  await installATCGitHubApp(ctx.context, {
    secrets: [],
    tokens: [],
    hasItem: true,
    hostFiles: ['gateway-token', 'github-app.json', 'imp-token'],
  });

  expect(tools.calls.map((call) => [call.argv[0], call.stdin])).toStrictEqual([
    ['ssh', `${ctx.appScript}\n`],
  ]);

  expect(ctx.out.join('')).toEndWith(
    'skip: /var/lib/atc-daemon-secrets/github-app.json exists\nok: atc-github-token published a new token\n',
  );
});

test('it stops with the host message when the first mint fails', async () => {
  const tools = buildStubCredentialTools({
    op: { vaults: { 'cloud-deploy': {} } },
    atcKey: { installed: true, zaiKey: 'zai_fixture_key' },
    host: buildMockCredentialsHostScenario({
      appMintError: 'the mint failed; read journalctl -u atc-github-token.service',
    }),
  });

  const ctx = await setupTest({ run: tools.run });

  await expect(
    installATCGitHubApp(ctx.context, {
      secrets: [],
      tokens: [],
      hasItem: true,
      hostFiles: ['github-app.json'],
    }),
  ).rejects.toMatchObject({ exitCode: 1 });

  expect(ctx.err.join('')).toBe('the mint failed; read journalctl -u atc-github-token.service\n');
});
