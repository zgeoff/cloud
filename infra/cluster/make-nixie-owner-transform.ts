import type { ResourceTransformation } from '@pulumi/pulumi';
import { Output, output } from '@pulumi/pulumi';
import { z } from 'zod';

const fields = z.record(z.string(), z.unknown());

// Extend the kit's secret Output at construction, before Pulumi serializes it.
// The kit writes settings into a ConfigMap. Keep the name in its generated Secret instead.
export function makeNixieOwnerTransform(ownerName: Output<string>): ResourceTransformation {
  return (args) => {
    if (args.type === 'kubernetes:core/v1:Secret' && args.name === 'nixie-secrets') {
      const files: unknown = args.props['stringData'];

      const stringData = output({ files, ownerName }).apply((values) => ({
        ...fields.parse(values.files),
        'owner-name': values.ownerName,
      }));

      return {
        props: { ...args.props, stringData },
        opts: args.opts,
      };
    }

    const spec: unknown = args.props['spec'];

    return args.type === 'kubernetes:apps/v1:StatefulSet' && args.name === 'nixie'
      ? {
          props: {
            ...args.props,
            spec: Output.isInstance(spec)
              ? spec.apply(buildSpecWithOwnerEnv)
              : buildSpecWithOwnerEnv(spec),
          },
          opts: args.opts,
        }
      : undefined;
  };
}

function buildSpecWithOwnerEnv(value: unknown) {
  const spec = fields.parse(value);
  const template = fields.parse(spec['template']);
  const pod = fields.parse(template['spec']);
  const containers = z.array(fields).parse(pod['containers']);
  const volumes = z.array(fields).parse(pod['volumes']);
  const volume = volumes.find((entry) => entry['name'] === 'secrets');
  const secret = fields.parse(volume?.['secret']);
  const name: unknown = secret['secretName'];
  const runtime = containers.find((entry) => entry['name'] === 'nixie');

  if (name === undefined || name === null || name === '' || runtime === undefined) {
    throw new Error('the nixie kit needs its runtime container and mounted Secret');
  }

  const env = z.array(fields).parse(runtime['env']);

  const updated = {
    ...runtime,
    env: [
      ...env,
      { name: 'NIXIE_OWNER_NAME', valueFrom: { secretKeyRef: { name, key: 'owner-name' } } },
    ],
  };

  const next = {
    ...template,
    spec: {
      ...pod,
      containers: containers.map((entry) => (entry === runtime ? updated : entry)),
    },
  };

  return { ...spec, template: next };
}
