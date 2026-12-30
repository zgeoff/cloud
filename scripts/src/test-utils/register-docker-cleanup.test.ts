import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { registerDockerCleanup } from './register-docker-cleanup.ts';

test('it removes the containers with their unnamed volumes, then the volumes and the networks', async () => {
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
    ['rm', '-f', '-v', 'case-job', 'case-shell'],
    ['volume', 'rm', '-f', 'case-state'],
    ['network', 'rm', '-f', 'case-net'],
  ]);
});

test('it fails on a removal that fails and still removes the rest', async () => {
  const temp = createTempDir('register-docker-cleanup-');
  const bin = join(temp.path, 'bin');

  createStubBin(bin, 'docker', {
    script: '#!/bin/sh\n[ "$1" != rm ] || { echo "daemon is gone" >&2; exit 1; }\n',
  });

  updateEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);

  const removeResources = registerDockerCleanup({
    containers: ['case-job'],
    volumes: ['case-state'],
  });

  // the early run holds the failure, so the after-test run skips this cleanup
  await expect(removeResources()).rejects.toThrow(
    'docker cleanup failed:\ndocker rm -f -v case-job exited 1: daemon is gone\n',
  );

  expect(readStubCalls(bin).map((call) => call.argv)).toStrictEqual([
    ['rm', '-f', '-v', 'case-job'],
    ['volume', 'rm', '-f', 'case-state'],
  ]);
});
