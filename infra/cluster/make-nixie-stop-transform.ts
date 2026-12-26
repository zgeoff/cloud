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

    if (!workload && !backup) {
      return replacement;
    }

    const spec: unknown = args.props['spec'];
    const stopped = backup ? { suspend: true } : { replicas: 0 };

    const stop = (value: unknown) => ({
      ...z.record(z.string(), z.unknown()).parse(value),
      ...stopped,
    });

    // Registration can wrap the whole spec. Keep its dependencies, secrecy and preview unknowns.
    return {
      props: { ...args.props, spec: Output.isInstance(spec) ? spec.apply(stop) : stop(spec) },
      opts: replacement?.opts ?? args.opts,
    };
  };
}
