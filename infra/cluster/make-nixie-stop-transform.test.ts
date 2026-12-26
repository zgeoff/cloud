import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { makeNixieStopTransform } from './make-nixie-stop-transform.ts';

test.each([
  ['kubernetes:apps/v1:StatefulSet', 'nixie'],
  ['kubernetes:apps/v1:Deployment', 'nixie-web'],
] as const)('it stops %s %s without changing its template or options', async (type, name) => {
  const transform = makeNixieStopTransform();
  const template = { image: output('fixture') };
  const opts = { protect: true };
  const props = { metadata: { name }, spec: { template, replicas: 1 } };

  const result = await transform({ custom: true, type, name, props, opts });

  expect(result?.props).toStrictEqual({ metadata: { name }, spec: { template, replicas: 0 } });
  expect(result?.opts).toBe(opts);
  expect(props.spec.replicas).toBe(1);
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
  ['kubernetes:core/v1:Secret', 'nixie-backup'],
  ['kubernetes:apps/v1:Deployment', 'other'],
  ['kubernetes:batch/v1:CronJob', 'other'],
] as const)('it leaves %s %s untouched', async (type, name) => {
  const transform = makeNixieStopTransform();

  const result = await transform({ custom: true, type, name, props: {}, opts: {} });

  expect(result).toBeUndefined();
});
