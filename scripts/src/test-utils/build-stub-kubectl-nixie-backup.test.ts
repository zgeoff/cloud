import { expect, test } from 'bun:test';
import { buildStubKubectlNixieBackup } from './build-stub-kubectl-nixie-backup.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it keeps the suspension and the annotation that a patch sets, and drops one set to null', async () => {
  const kubectl = buildStubKubectlNixieBackup({
    liveImage: undefined,
    annotations: { first: '1' },
  });

  const runner = buildStubRunner(kubectl.handler);

  await runner.run([
    'kubectl',
    '--namespace',
    'nixie',
    'patch',
    'cronjob',
    'nixie-store-backup',
    '--patch',
    '{"metadata":{"annotations":{"first":null,"second":"2"}},"spec":{"suspend":true}}',
  ]);

  expect(kubectl.cronJob()).toStrictEqual({ suspend: true, annotations: { second: '2' } });
});

test('it prints nothing for a StatefulSet that does not exist', async () => {
  const kubectl = buildStubKubectlNixieBackup({ liveImage: undefined });
  const runner = buildStubRunner(kubectl.handler);

  const result = await runner.run([
    'kubectl',
    '--namespace',
    'nixie',
    'get',
    'statefulset',
    'nixie',
  ]);

  expect(result.stdout.toString()).toBe('');
});
