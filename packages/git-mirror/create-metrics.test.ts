import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMetrics } from './create-metrics.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'git-mirror-metrics-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  return { file: join(root, 'git_mirror.prom') };
}

test('#createMetrics writes the count of each outcome and the directory size to its file', async () => {
  const ctx = await setupTest();

  const metrics = createMetrics(ctx.file);

  await metrics.writeAnswer('ok');
  await metrics.writeAnswer('ok');
  await metrics.writeAnswer('timeout');
  await metrics.writeDirectoryBytes(512);

  const text = await readFile(ctx.file, 'utf8');

  expect(text.split('\n').filter((line) => !line.startsWith('#'))).toStrictEqual([
    'git_mirror_answers_total{outcome="ok"} 2',
    'git_mirror_answers_total{outcome="timeout"} 1',
    'git_mirror_directory_bytes 512',
    '',
  ]);
});
