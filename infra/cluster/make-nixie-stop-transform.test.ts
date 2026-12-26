import { expect, test } from 'bun:test';
import type { CustomResourceOptions } from '@pulumi/pulumi';
import { Output, isSecret, output, secret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { makeNixieStopTransform } from './make-nixie-stop-transform.ts';

test.each([
  [
    'kubernetes:apps/v1:StatefulSet',
    'nixie',
    { protect: true, deleteBeforeReplace: true, replaceOnChanges: ['spec.volumeClaimTemplates'] },
  ],
  ['kubernetes:apps/v1:Deployment', 'nixie-web', { protect: true }],
] satisfies [string, string, CustomResourceOptions][])(
  'it stops %s %s without changing its template',
  async (type, name, expected) => {
    const transform = makeNixieStopTransform();
    const template = { image: output('fixture') };
    const opts = { protect: true };
    const props = { metadata: { name }, spec: { template, replicas: 1 } };

    const result = await transform({ custom: true, type, name, props, opts });

    expect(result?.props).toStrictEqual({ metadata: { name }, spec: { template, replicas: 0 } });
    expect(result?.opts).toStrictEqual(expected);
    expect(props.spec.replicas).toBe(1);
  },
);

test('it stops a workload whose spec the engine hands over as a secret Output', async () => {
  const transform = makeNixieStopTransform();

  const props = {
    metadata: { name: 'nixie' },
    spec: secret({ serviceName: 'nixie', replicas: 1 }),
  };

  const result = await transform({
    custom: true,
    type: 'kubernetes:apps/v1:StatefulSet',
    name: 'nixie',
    props,
    opts: {},
  });

  const spec: unknown = result?.props['spec'];

  invariant(Output.isInstance(spec), 'the stopped spec stays an Output');

  const stopped = await resolveOutput(spec);
  const secrecy = await isSecret(spec);

  expect(stopped).toStrictEqual({ serviceName: 'nixie', replicas: 0 });
  expect(secrecy).toBe(true);
});

test('it suspends the backup and keeps its schedule and dependencies', async () => {
  const transform = makeNixieStopTransform();
  const opts = { dependsOn: [] };

  const result = await transform({
    custom: true,
    type: 'kubernetes:batch/v1:CronJob',
    name: 'nixie-backup',
    props: { spec: { schedule: '0 4 * * *', suspend: false } },
    opts,
  });

  expect(result?.props).toStrictEqual({ spec: { schedule: '0 4 * * *', suspend: true } });
  expect(result?.opts).toBe(opts);
});

test.each([
  ['kubernetes:core/v1:Service', 'nixie'],
  ['kubernetes:apps/v1:Deployment', 'other'],
  ['kubernetes:batch/v1:CronJob', 'other'],
] as const)('it leaves %s %s untouched', async (type, name) => {
  const transform = makeNixieStopTransform();

  const result = await transform({ custom: true, type, name, props: {}, opts: {} });

  expect(result).toBeUndefined();
});

test('it releases the fixed backup Secret name before restoring v1 credentials', async () => {
  const transform = makeNixieStopTransform();

  const result = await transform({
    custom: true,
    type: 'kubernetes:core/v1:Secret',
    name: 'nixie-backup',
    props: {
      metadata: { name: 'nixie-backup', namespace: 'nixie' },
      stringData: { NIXIE_BACKUP_DATA_PASSWORD: 'fixture' },
    },
    opts: { dependsOn: [] },
  });

  const expected = {
    props: {
      metadata: { name: 'nixie-backup', namespace: 'nixie' },
      stringData: { NIXIE_BACKUP_DATA_PASSWORD: 'fixture' },
    },
    opts: { deleteBeforeReplace: true, dependsOn: [] },
  };

  expect(result).toStrictEqual(expected);
});
