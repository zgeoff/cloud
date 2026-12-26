import { expect, mock, test } from 'bun:test';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  const envFile = '/work/program/.env';

  // the files readText finds, by path
  const files = new Map<string, string>();

  // answers op, which exits 97 until a test gives it an answer
  const op = mock<StubHandler>();
  const runner = buildStubRunner(op);

  return {
    envFile,
    files,
    op,
    calls: runner.calls,
    run: async (given: Readonly<{ githubActions?: string }> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const result = await maskDeploySecrets({
        envFile,
        githubActions: 'true',
        readText: (path) => {
          const text = files.get(path);

          return text === undefined
            ? Promise.reject(new Error(`ENOENT: no such file or directory, open '${path}'`))
            : Promise.resolve(text);
        },
        run: runner.run,
        printOut,
        printErr,
        ...given,
      });

      return {
        result,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },
    resolve: [
      'op',
      'run',
      '--no-masking',
      `--env-file=${envFile}`,
      '--',
      'bun',
      '--print',
      'JSON.stringify(process.env)',
    ],
  };
}

test('it masks each named value on both streams and returns the whole environment', async () => {
  const ctx = setupTest();

  ctx.files.set(
    ctx.envFile,
    '# the Onidel provider\nONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n\nexport PULUMI_CONFIG_PASSPHRASE = op://cloud-deploy/pulumi/passphrase\n',
  );

  ctx.op.mockImplementation(
    buildStubOpRunEnv(ctx.envFile, {
      PATH: '/usr/bin:/bin',
      ONIDEL_API_KEY: 'onidel-key-1234',
      PULUMI_CONFIG_PASSPHRASE: 'pass=phrase-5678',
    }),
  );

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: {
      PATH: '/usr/bin:/bin',
      ONIDEL_API_KEY: 'onidel-key-1234',
      PULUMI_CONFIG_PASSPHRASE: 'pass=phrase-5678',
    },
    stdout: `::add-mask::onidel-key-1234\n::add-mask::pass=phrase-5678\nmask-deploy-secrets: masked 2 of the 2 values in ${ctx.envFile}\n`,
    stderr: '::add-mask::onidel-key-1234\n::add-mask::pass=phrase-5678\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.resolve]);
});

test('it fails before op runs on a line that sets no name', async () => {
  const ctx = setupTest();

  ctx.files.set(
    ctx.envFile,
    'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\nCLOUDFLARE-API-TOKEN=op://cloud-deploy/cloudflare/credential\n',
  );

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: line 2 of the env file sets no NAME=value\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it fails and names the variable when op run sets no value for it', async () => {
  const ctx = setupTest();

  ctx.files.set(
    ctx.envFile,
    'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\nCLOUDFLARE_API_TOKEN=op://cloud-deploy/cloudflare/credential\n',
  );

  ctx.op.mockImplementation(buildStubOpRunEnv(ctx.envFile, { ONIDEL_API_KEY: 'onidel-key-1234' }));

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: op run set no CLOUDFLARE_API_TOKEN\n',
  });
});

test('it fails without printing the output when op s child prints no environment', async () => {
  const ctx = setupTest();

  ctx.files.set(ctx.envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');

  // the NUL-separated records of `env -0`, which are not the JSON the resolve asks for
  ctx.op.mockReturnValue({ stdout: 'ONIDEL_API_KEY=onidel-key-1234\0' });

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: 1,
    stdout: '',
    stderr: "mask-deploy-secrets: op run's child printed no environment of names and values\n",
  });
});

test('it fails on an environment whose value is not a string', async () => {
  const ctx = setupTest();

  ctx.files.set(ctx.envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');
  ctx.op.mockReturnValue({ stdout: '{"ONIDEL_API_KEY":["onidel-key-1234"]}\n' });

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: 1,
    stdout: '',
    stderr: "mask-deploy-secrets: op run's child printed no environment of names and values\n",
  });
});

test('it passes on only op s error lines, and none of its output, when op run fails', async () => {
  const ctx = setupTest();

  ctx.files.set(ctx.envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');

  // op 2.40.0's error for a reference whose item the account can't read, beside a line that is not
  // one of op's errors
  ctx.op.mockReturnValue({
    exitCode: 1,
    stdout: '{"ONIDEL_API_KEY":"onidel-key-1234"}\n',
    stderr:
      'onidel-key-1234\n[ERROR] 2026/12/26 19:00:00 could not resolve item UUID for item onidel: could not find item onidel in vault cloud-deploy\n',
  });

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/12/26 19:00:00 could not resolve item UUID for item onidel: could not find item onidel in vault cloud-deploy\nmask-deploy-secrets: op run failed (exit 1)\n',
  });
});

test('it refuses outside github actions, where nothing would hide the values', async () => {
  const ctx = setupTest();

  ctx.files.set(ctx.envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');

  const outcome = await ctx.run({ githubActions: '' });

  expect(outcome).toStrictEqual({
    result: 2,
    stdout: '',
    stderr: 'mask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it fails before op runs when the env file is missing', async () => {
  const ctx = setupTest();

  const outcome = await ctx.run();

  expect(outcome).toStrictEqual({
    result: 1,
    stdout: '',
    stderr: `mask-deploy-secrets: ENOENT: no such file or directory, open '${ctx.envFile}'\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});
