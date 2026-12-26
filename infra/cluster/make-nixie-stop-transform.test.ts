import { expect, test } from 'bun:test';
import type { CustomResourceOptions, Resource } from '@pulumi/pulumi';
import { Output, isSecret, output, runtime } from '@pulumi/pulumi';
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

test.each([
  ['kubernetes:apps/v1:StatefulSet', 'nixie', { replicas: 1 }, { replicas: 0 }],
  ['kubernetes:apps/v1:Deployment', 'nixie-web', { replicas: 1 }, { replicas: 0 }],
  ['kubernetes:batch/v1:CronJob', 'nixie-backup', { suspend: false }, { suspend: true }],
] as const)(
  'it stops a secret Output spec for %s %s and keeps its dependencies',
  async (type, name, initial, stopped) => {
    const urn = 'urn:pulumi:test::cloud::command:local:Command::images';

    const spec: unknown = runtime.deserializeProperty({
      [runtime.specialSigKey]: runtime.specialOutputValueSig,
      value: { ...initial, template: { image: 'fixture' } },
      dependencies: [urn],
      secret: true,
    });

    const transform = makeNixieStopTransform();

    const result = await transform({
      custom: true,
      type,
      name,
      props: { spec },
      opts: { protect: true },
    });

    const changed: unknown = result?.props['spec'];

    invariant(Output.isInstance(changed));

    const dependencies = new Set<Resource>();

    await runtime.serializeProperty('spec', changed, dependencies);

    const urns = await Promise.all(
      [...dependencies].map((resource) => resolveOutput(resource.urn)),
    );

    const expected =
      type === 'kubernetes:apps/v1:StatefulSet'
        ? {
            protect: true,
            deleteBeforeReplace: true,
            replaceOnChanges: ['spec.volumeClaimTemplates'],
          }
        : { protect: true };

    await expect(isSecret(changed)).resolves.toBeTrue();

    await expect(resolveOutput(changed)).resolves.toStrictEqual({
      ...stopped,
      template: { image: 'fixture' },
    });

    expect(urns).toStrictEqual([urn]);
    expect(result?.opts).toStrictEqual(expected);
  },
);

test('it leaves an unknown preview spec unknown', async () => {
  const spec: unknown = runtime.deserializeProperty({
    [runtime.specialSigKey]: runtime.specialOutputValueSig,
  });

  const transform = makeNixieStopTransform();

  const result = await transform({
    custom: true,
    type: 'kubernetes:apps/v1:StatefulSet',
    name: 'nixie',
    props: { spec },
    opts: {},
  });

  await expect(runtime.serializeProperty('spec', result?.props['spec'])).resolves.toBe(
    runtime.unknownValue,
  );
});
