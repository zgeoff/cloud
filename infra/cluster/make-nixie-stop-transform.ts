import type { ResourceTransform } from '@pulumi/pulumi';
import { Output } from '@pulumi/pulumi';
import { z } from 'zod';
import { replaceNixieResources } from './replace-nixie-resources.ts';

// The kit declares one replica and an unsuspended schedule. Removing this transform
// restores both without changing the pod template, claim or backup repositories.
export function makeNixieStopTransform(): ResourceTransform {
  return (args) => {
    // On rollback the pinned kit must restore the immutable v1 claim template at zero replicas.
    const replacement = replaceNixieResources(args);

    const workload =
      (args.type === 'kubernetes:apps/v1:StatefulSet' && args.name === 'nixie') ||
      (args.type === 'kubernetes:apps/v1:Deployment' && args.name === 'nixie-web');

    const backup = args.type === 'kubernetes:batch/v1:CronJob' && args.name === 'nixie-backup';
    const stopped = backup ? { suspend: true } : { replicas: 0 };

    return workload || backup
      ? {
          props: { ...args.props, spec: buildStoppedSpec(args.props['spec'], stopped) },
          opts: replacement?.opts ?? args.opts,
        }
      : replacement;
  };
}

const specSchema = z.record(z.string(), z.unknown());

function buildStoppedSpec(spec: unknown, stopped: Record<string, unknown>): unknown {
  const build = (value: unknown) => ({ ...specSchema.parse(value), ...stopped });

  // the engine hands the transform a spec that depends on other resources as one Output
  return Output.isInstance(spec) ? spec.apply(build) : build(spec);
}
