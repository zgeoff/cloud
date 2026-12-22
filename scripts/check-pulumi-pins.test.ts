import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('check-pulumi-pins-');
  const repo = join(temp.path, 'repo');

  await mkdir(join(repo, 'infra'), { recursive: true });
  await mkdir(join(repo, 'sdk', 'onidel'), { recursive: true });

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-pulumi-pins.sh'),
    args: [repo],
    commands: ['dirname', 'jq'],
    env: {},
    infra: join(repo, 'infra', 'package.json'),
    sdk: join(repo, 'sdk', 'onidel', 'package.json'),
  };
}

test('it passes silently when the pins match', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.infra,
    '{"dependencies":{"@pulumi/pulumi":"3.264.0","@pulumi/tls":"5.6.1"}}\n',
  );

  await writeFile(ctx.sdk, '{"dependencies":{"@pulumi/pulumi":"3.264.0"}}\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it fails with both versions when the pins differ', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"3.264.0"}}\n');
  await writeFile(ctx.sdk, '{"dependencies":{"@pulumi/pulumi":"3.251.0"}}\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "@pulumi/pulumi pins differ: infra/package.json has '3.264.0', sdk/onidel/package.json has '3.251.0'\nchange infra's pin, then run: bun run sdk:gen\n",
  });
});

test('it fails when the sdk has no pin', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{"dependencies":{"@pulumi/pulumi":"3.264.0"}}\n');
  await writeFile(ctx.sdk, '{"dependencies":{}}\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "@pulumi/pulumi pins differ: infra/package.json has '3.264.0', sdk/onidel/package.json has ''\nchange infra's pin, then run: bun run sdk:gen\n",
  });
});

test('it fails when neither file has a pin', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.infra, '{}\n');
  await writeFile(ctx.sdk, '{}\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "@pulumi/pulumi pins differ: infra/package.json has '', sdk/onidel/package.json has ''\nchange infra's pin, then run: bun run sdk:gen\n",
  });
});
