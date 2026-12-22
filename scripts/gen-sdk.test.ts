import { expect, mock, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { genSDK } from './gen-sdk.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer, StubHandler } from './src/test-utils/build-stub-runner.ts';

// The stand-ins answer for bun and pulumi. Pulumi's writes the folder that `pulumi package
// gen-sdk --language nodejs --out sdk/.gen` writes, checked with Pulumi 3.276.0 on 2026-12-22.
async function setupTest() {
  const temp = createTempDir('gen-sdk-');
  const repo = join(temp.path, 'repo');
  const sdk = join(repo, 'sdk', 'onidel');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  await mkdir(join(repo, 'infra'), { recursive: true });
  await mkdir(sdk, { recursive: true });

  await writeFile(
    join(repo, 'infra', 'package.json'),
    '{"dependencies":{"@pulumi/pulumi":"3.2.1"}}\n',
  );

  await writeFile(join(sdk, 'stale.ts'), 'export {};\n');

  return {
    repo,
    sdk,
    printOut,
    printErr,

    // runs the generation; a handler given here answers a command before the stand-ins do
    generate: async (...handlers: readonly StubHandler[]) => {
      const runner = buildStubRunner(...handlers, async (call) => {
        if (call.argv.slice(0, 2).join(' ') === 'pulumi package') {
          await mkdir(join(repo, 'sdk', '.gen', 'nodejs'), { recursive: true });

          await writeFile(
            join(repo, 'sdk', '.gen', 'nodejs', 'package.json'),
            '{"name":"@sdk/onidel","version":"0.1.0","dependencies":{"@types/node":"^18","@pulumi/pulumi":"^3.0.0"}}',
          );
        }

        return {};
      });

      const exitCode = await genSDK({ repo, runAttached: runner.run, printOut, printErr });

      return { exitCode, calls: runner.calls };
    },
  };
}

test('it replaces the sdk with the generated one, pinned as infra is, then installs and builds', async () => {
  const ctx = await setupTest();
  const result = await ctx.generate();

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.calls.map((call) => [call.argv, call.options])).toStrictEqual(
    [
      ['bun', 'run', 'provider:build'],
      [
        'pulumi',
        'package',
        'gen-sdk',
        './provider/bin/pulumi-resource-onidel',
        '--language',
        'nodejs',
        '--out',
        'sdk/.gen',
      ],
      ['bun', 'install'],
      ['bun', 'run', 'sdk:build'],
    ].map((argv) => [argv, { cwd: ctx.repo }]),
  );

  const manifest = await Bun.file(join(ctx.sdk, 'package.json')).text();

  // the layout jq writes, which the committed package.json has
  expect(manifest).toBe(
    `{
  "name": "@sdk/onidel",
  "version": "0.1.0",
  "dependencies": {
    "@types/node": "^18",
    "@pulumi/pulumi": "3.2.1"
  },
  "main": "bin/index.js",
  "types": "bin/index.d.ts"
}
`,
  );

  expect([
    existsSync(join(ctx.sdk, 'stale.ts')),
    existsSync(join(ctx.repo, 'sdk', '.gen')),
    existsSync(join(ctx.sdk, 'package.json.tmp')),
  ]).toStrictEqual([false, false, false]);
});

test.each([
  { failing: 'bun run', calls: 1, keepsSDK: true },
  { failing: 'pulumi package', calls: 2, keepsSDK: false },
  { failing: 'bun install', calls: 3, keepsSDK: false },
])('it stops with the exit code of a failed $failing', async (row) => {
  const ctx = await setupTest();

  // keyed by the command's first two words, so every other command reaches the stand-ins
  const failures: Readonly<Record<string, StubAnswer>> = {
    [row.failing]: { exitCode: 3, stderr: `${row.failing} failed\n` },
  };

  const result = await ctx.generate((call) => failures[call.argv.slice(0, 2).join(' ')]);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 3, stdout: '', stderr: `${row.failing} failed\n` });

  expect(result.calls).toHaveLength(row.calls);
  expect(existsSync(join(ctx.sdk, 'stale.ts'))).toBe(row.keepsSDK);
});
