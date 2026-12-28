import { expect, test } from 'bun:test';
import type { Resource } from '@pulumi/pulumi';
import { DependencyResource, Output, isSecret, output, runtime, secret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { makeNixieOwnerTransform } from './make-nixie-owner-transform.ts';

function setupTest() {
  const transform = makeNixieOwnerTransform(secret('fixture-owner'));

  return {
    transformSpec: (spec: unknown) => {
      const result = transform({
        resource: new DependencyResource(
          'urn:pulumi:test::cloud::kubernetes:apps/v1:StatefulSet::nixie',
        ),
        type: 'kubernetes:apps/v1:StatefulSet',
        name: 'nixie',
        props: { spec },
        opts: { protect: true },
      });

      const changed: unknown = result?.props['spec'];

      return changed;
    },
  };
}

test('it keeps a plain spec and reuses the mounted Secret name Output', () => {
  const ctx = setupTest();
  const secretName = output('fixture-secret');
  const volumes = [{ name: 'secrets', secret: { secretName } }];
  const containers = [{ name: 'nixie', env: [] }];
  const changed = ctx.transformSpec({ template: { spec: { volumes, containers } } });

  expect(Output.isInstance(changed)).toBeFalse();

  expect(changed).toHaveProperty(
    'template.spec.containers.0.env.0.valueFrom.secretKeyRef.name',
    expect.toSatisfy((value: unknown) => value === secretName),
  );
});

test.each([false, true])(
  'it preserves deferred spec secrecy (%s) and injects only an owner reference',
  async (sensitive) => {
    const ctx = setupTest();
    const urn = 'urn:pulumi:test::cloud::kubernetes:core/v1:Secret::nixie-secrets';
    const volumes = [{ name: 'secrets', secret: { secretName: 'fixture-secret' } }];
    const existing = { name: 'EXISTING', value: 'fixture' };
    const containers = [{ name: 'nixie', env: [existing] }];

    const spec: unknown = runtime.deserializeProperty({
      [runtime.specialSigKey]: runtime.specialOutputValueSig,
      value: { replicas: 1, template: { spec: { volumes, containers } } },
      dependencies: [urn],
      secret: sensitive,
    });

    const changed = ctx.transformSpec(spec);

    invariant(Output.isInstance(changed));

    const dependencies = new Set<Resource>();

    await runtime.serializeProperty('spec', changed, dependencies);

    const urns = await Promise.all(
      [...dependencies].map((resource) => resolveOutput(resource.urn)),
    );

    const owner = {
      name: 'NIXIE_OWNER_NAME',
      valueFrom: { secretKeyRef: { name: 'fixture-secret', key: 'owner-name' } },
    };

    expect(urns).toStrictEqual([urn]);

    await expect(isSecret(changed)).resolves.toBe(sensitive);

    await expect(resolveOutput(changed)).resolves.toStrictEqual({
      replicas: 1,
      template: { spec: { volumes, containers: [{ name: 'nixie', env: [existing, owner] }] } },
    });
  },
);

test('it keeps an unknown owner workload spec unknown during preview', async () => {
  const ctx = setupTest();

  const spec: unknown = runtime.deserializeProperty({
    [runtime.specialSigKey]: runtime.specialOutputValueSig,
  });

  const changed = ctx.transformSpec(spec);

  invariant(Output.isInstance(changed));

  await expect(runtime.serializeProperty('spec', changed)).resolves.toBe(runtime.unknownValue);
});
