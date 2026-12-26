import { expect, test } from 'bun:test';
import { buildStubOpRunEnv } from './build-stub-op-run-env.ts';
import { buildStubRunner } from './build-stub-runner.ts';

function setupTest() {
  const runner = buildStubRunner(
    buildStubOpRunEnv('/work/program/.env', { ONIDEL_API_KEY: 'onidel-key-1234' }),
  );

  return { run: runner.run };
}

test('it answers the resolve call with the values as the json of an environment', async () => {
  const ctx = setupTest();

  const result = await ctx.run([
    'op',
    'run',
    '--no-masking',
    '--env-file=/work/program/.env',
    '--',
    'bun',
    '--print',
    'JSON.stringify(process.env)',
  ]);

  expect({ exitCode: result.exitCode, stdout: result.stdout.toString() }).toStrictEqual({
    exitCode: 0,
    stdout: '{"ONIDEL_API_KEY":"onidel-key-1234"}\n',
  });
});

test('it leaves a call of another env file to the next stand-in', async () => {
  const ctx = setupTest();

  const result = await ctx.run([
    'op',
    'run',
    '--no-masking',
    '--env-file=/work/other/.env',
    '--',
    'bun',
    '--print',
    'JSON.stringify(process.env)',
  ]);

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 97,
    stderr:
      'unexpected: ["op","run","--no-masking","--env-file=/work/other/.env","--","bun","--print","JSON.stringify(process.env)"]\n',
  });
});
