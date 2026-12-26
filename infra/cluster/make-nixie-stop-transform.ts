import type { ResourceTransform } from '@pulumi/pulumi';
import { z } from 'zod';

// The kit declares one replica and an unsuspended schedule. Removing this transform
// restores both without changing the pod template, claim or backup repositories.
export function makeNixieStopTransform(): ResourceTransform {
  return (args) => {
    const workload =
      (args.type === 'kubernetes:apps/v1:StatefulSet' && args.name === 'nixie') ||
      (args.type === 'kubernetes:apps/v1:Deployment' && args.name === 'nixie-web');

    const backup = args.type === 'kubernetes:batch/v1:CronJob' && args.name === 'nixie-backup';
    const stopped = backup ? { suspend: true } : { replicas: 0 };

    return workload || backup
      ? {
          props: {
            ...args.props,
            spec: { ...z.record(z.string(), z.unknown()).parse(args.props['spec']), ...stopped },
          },
          opts: args.opts,
        }
      : undefined;
  };
}
