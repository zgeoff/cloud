import { expect, onTestFinished, test } from 'bun:test';
import { isSecret, output, runtime, secret } from '@pulumi/pulumi';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { waitForNixieUpdateBackup } from './wait-for-nixie-update-backup.ts';

function setupTest() {
  const stub = buildStubResourceMocks([], { 'command:local:run': { stdout: 'no backup' } });

  onTestFinished(() => {
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  return { stub };
}

test('it runs the backup script on an up, with the image in the environment and the kubeconfig on stdin', async () => {
  const ctx = setupTest();

  await runtime.setMocks(ctx.stub.mocks, 'geoff-cloud', 'test', false);

  const namespace = waitForNixieUpdateBackup({
    namespace: output('nixie'),
    after: secret('sandbox images added'),
    image: 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb',
    updateWithoutBackup: undefined,
    kubeconfig: secret('apiVersion: v1\n'),
  });

  const value = await resolveOutput(namespace);
  const isValueSecret = await isSecret(namespace);

  expect({ value, isValueSecret }).toStrictEqual({ value: 'nixie', isValueSecret: false });

  expect(ctx.stub.inputs.get('command:local:run')).toMatchObject({
    command: 'bun ../scripts/run-nixie-update-backup.ts',
    environment: {
      NIXIE_UPDATE_IMAGE: 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb',
      NIXIE_UPDATE_WITHOUT_BACKUP: '',
    },
  });
});

test('it runs nothing on a preview', async () => {
  const ctx = setupTest();

  await runtime.setMocks(ctx.stub.mocks, 'geoff-cloud', 'test', true);

  const namespace = waitForNixieUpdateBackup({
    namespace: output('nixie'),
    after: 'sandbox images added',
    image: 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb',
    updateWithoutBackup: undefined,
    kubeconfig: secret('apiVersion: v1\n'),
  });

  const value = await resolveOutput(namespace);

  expect({ value, calls: [...ctx.stub.inputs.keys()] }).toStrictEqual({
    value: 'nixie',
    calls: [],
  });
});
