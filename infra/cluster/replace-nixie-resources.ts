import type { ResourceTransformArgs } from '@pulumi/pulumi';

// The v1 claim template is immutable. A replacement must release its fixed name first.
export function replaceNixieResources(args: ResourceTransformArgs) {
  return args.type === 'kubernetes:apps/v1:StatefulSet' && args.name === 'nixie'
    ? {
        props: args.props,
        opts: {
          ...args.opts,
          replaceOnChanges: ['spec.volumeClaimTemplates'],
          deleteBeforeReplace: true,
        },
      }
    : undefined;
}
