import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildPositionsRepairScript } from './build-positions-repair-script.ts';

function setupTest() {
  const temp = createTempDir('positions-repair-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'repair.sh'),
    positionsFile: join(temp.path, 'positions.yml'),
    args: [],
    commands: ['bash', 'mv', 'stat'],
    env: {},
  };
}

test('it sets a position past its file’s size back to 0, and keeps the others', async () => {
  const ctx = setupTest();
  const rotated = join(ctx.tempDirectory, '0.log');
  const grown = join(ctx.tempDirectory, '1.log');

  writeFileSync(rotated, 'new\n');
  writeFileSync(grown, 'line one\nline two\n');

  writeFileSync(
    ctx.positionsFile,
    `positions:\n  ? path: ${rotated}\n    labels: '{}'\n  : "900"\n  ? path: ${grown}\n    labels: '{}'\n  : "9"\n`,
  );

  writeFileSync(ctx.script, buildPositionsRepairScript(ctx.positionsFile));

  const result = await runBashScript(ctx);

  expect({ result, positions: readFileSync(ctx.positionsFile, 'utf8') }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    positions: `positions:\n  ? path: ${rotated}\n    labels: '{}'\n  : "0"\n  ? path: ${grown}\n    labels: '{}'\n  : "9"\n`,
  });
});

test('it leaves a missing positions file missing', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.script, buildPositionsRepairScript(ctx.positionsFile));

  const result = await runBashScript(ctx);

  expect({ result, exists: existsSync(ctx.positionsFile) }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    exists: false,
  });
});
