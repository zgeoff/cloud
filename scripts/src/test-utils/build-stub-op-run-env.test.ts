import { expect, test } from 'bun:test';
import { buildStubOpRunEnv } from './build-stub-op-run-env.ts';
import { buildStubRunner } from './build-stub-runner.ts';

function setupTest() {
  const runner = buildStubRunner(
    buildStubOpRunEnv('/work/program/.env', { ONIDEL_API_KEY: 'onidel-key-1234' }),
  );

  return { run: runner.run };
}

test('it answers the env call with each value and the path, each ending in a nul', async () => {
  const ctx = setupTest();

  const result = await ctx.run([
    'op',
    'run',
    '--no-masking',
    '--env-file=/work/program/.env',
    '--',
    'env',
    '-0',
  ]);

  expect({ exitCode: result.exitCode, stdout: result.stdout.toString() }).toStrictEqual({
    exitCode: 0,
    stdout: 'PATH=/usr/bin:/bin\0ONIDEL_API_KEY=onidel-key-1234\0',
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
    'env',
    '-0',
  ]);

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 97,
    stderr:
      'unexpected: ["op","run","--no-masking","--env-file=/work/other/.env","--","env","-0"]\n',
  });
});
