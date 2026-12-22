import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { registerDockerCleanup } from './register-docker-cleanup.ts';

test('it removes the containers then the volumes and the networks', async () => {
  const temp = createTempDir('register-docker-cleanup-');
  const bin = join(temp.path, 'bin');

  createStubBin(bin, 'docker', {});
  updateEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);

  const removeResources = registerDockerCleanup({
    containers: ['case-job', 'case-shell'],
    volumes: ['case-state'],
    networks: ['case-net'],
  });

  await removeResources();

  expect(readStubCalls(bin).map((call) => call.argv)).toStrictEqual([
    ['rm', '-f', 'case-job', 'case-shell'],
    ['volume', 'rm', '-f', 'case-state'],
    ['network', 'rm', 'case-net'],
  ]);
});
