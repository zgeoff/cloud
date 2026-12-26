import { expect, mock, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest(
  envText: string,
  ...handlers: readonly ((envFile: string) => StubHandler)[]
) {
  const temp = createTempDir('mask-deploy-secrets-');
  const envFile = join(temp.path, '.env');

  await writeFile(envFile, envText);

  const runner = buildStubRunner(...handlers.map((handler) => handler(envFile)));

  return {
    envFile,
    calls: runner.calls,
    run: async (given: Readonly<{ envFile?: string; githubActions?: string }> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await maskDeploySecrets({
        envFile,
        githubActions: 'true',
        run: runner.run,
        printOut,
        printErr,
        ...given,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },
    opRun: ['op', 'run', '--no-masking', `--env-file=${envFile}`, '--', 'env', '-0'],
  };
}

test('it registers a mask for each value the env file names, and for nothing else', async () => {
  const ctx = await setupTest(
    '# the Onidel provider\nONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n\nexport PULUMI_CONFIG_PASSPHRASE = op://cloud-deploy/pulumi/passphrase\n',
    (envFile) =>
      buildStubOpRunEnv(envFile, {
        ONIDEL_API_KEY: 'onidel-key-1234',
        PULUMI_CONFIG_PASSPHRASE: 'pass=phrase-5678',
      }),
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `::add-mask::onidel-key-1234\n::add-mask::pass=phrase-5678\nmask-deploy-secrets: masked 2 of the 2 values in ${ctx.envFile}\n`,
    stderr: '',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.opRun]);
});

test('it masks a value of several lines whole, escaped for a workflow command', async () => {
  const ctx = await setupTest('K3S_KUBECONFIG=op://cloud-deploy/k3s/kubeconfig\n', (envFile) =>
    buildStubOpRunEnv(envFile, {
      K3S_KUBECONFIG: 'apiVersion: v1\r\n  token: 50%-secret-token\nkind: Config\n',
    }),
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `::add-mask::apiVersion: v1%0D%0A  token: 50%25-secret-token%0Akind: Config%0A\nmask-deploy-secrets: masked 1 of the 1 values in ${ctx.envFile}\n`,
    stderr: '',
  });
});

test('it masks a 4-character value and leaves a 3-character one', async () => {
  const ctx = await setupTest(
    'NIXIE_V2_OWNER_NAME=op://cloud-deploy/nixie/owner\nTAILSCALE_TAILNET=op://cloud-deploy/tailscale/tailnet\n',
    (envFile) =>
      buildStubOpRunEnv(envFile, { NIXIE_V2_OWNER_NAME: 'oak7', TAILSCALE_TAILNET: ' - ' }),
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `::add-mask::oak7\nmask-deploy-secrets: masked 1 of the 2 values in ${ctx.envFile}\n`,
    stderr: '',
  });
});

test('it fails before op runs on a line that sets no name', async () => {
  const ctx = await setupTest(
    'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\nCLOUDFLARE-API-TOKEN=op://cloud-deploy/cloudflare/credential\n',
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: line 2 of the env file sets no NAME=value\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it fails and names the variable when op run sets no value for it', async () => {
  const ctx = await setupTest(
    'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\nCLOUDFLARE_API_TOKEN=op://cloud-deploy/cloudflare/credential\n',
    (envFile) => buildStubOpRunEnv(envFile, { ONIDEL_API_KEY: 'onidel-key-1234' }),
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: op run set no CLOUDFLARE_API_TOKEN\n',
  });
});

test('it passes on only op s error lines, and none of its output, when op run fails', async () => {
  // op 2.40.0's error for a reference whose item the account can't read, beside a line that is not
  // one of op's errors
  const ctx = await setupTest('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n', () => () => ({
    exitCode: 1,
    stdout: 'ONIDEL_API_KEY=onidel-key-1234\0',
    stderr:
      'onidel-key-1234\n[ERROR] 2026/12/26 19:00:00 could not resolve item UUID for item onidel: could not find item onidel in vault cloud-deploy\n',
  }));

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/12/26 19:00:00 could not resolve item UUID for item onidel: could not find item onidel in vault cloud-deploy\nmask-deploy-secrets: op run failed (exit 1)\n',
  });
});

test('it refuses outside github actions, where nothing would hide the values', async () => {
  const ctx = await setupTest('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');
  const result = await ctx.run({ githubActions: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'mask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values; run op run without --no-masking instead\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it fails before op runs when the env file is missing', async () => {
  const ctx = await setupTest('');

  const missing = join(ctx.envFile, '..', 'missing.env');

  const result = await ctx.run({ envFile: missing });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `mask-deploy-secrets: ENOENT: no such file or directory, open '${missing}'\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});
