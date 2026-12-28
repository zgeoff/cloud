import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeNixieDoctorKubeconfig } from './write-nixie-doctor-kubeconfig.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'write-nixie-doctor-kubeconfig-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  return { directory };
}

test('it writes the kubeconfig as config in the folder, readable by its owner alone', async () => {
  const ctx = await setupTest();

  await writeNixieDoctorKubeconfig(ctx.directory, 'apiVersion: v1\n');

  const path = join(ctx.directory, 'config');

  const text = await readFile(path, 'utf8');
  const file = await stat(path);

  expect({ text, mode: file.mode % 0o1000 }).toStrictEqual({
    text: 'apiVersion: v1\n',
    mode: 0o600,
  });
});
