import type { ResourceTransformArgs } from '@pulumi/pulumi';

// The v1 claim template is immutable. Both replacements must release their fixed names first.
export function replaceNixieResources(args: ResourceTransformArgs) {
  if (args.type === 'kubernetes:apps/v1:StatefulSet' && args.name === 'nixie') {
    return {
      props: args.props,
      opts: {
        ...args.opts,
        replaceOnChanges: ['spec.volumeClaimTemplates'],
        deleteBeforeReplace: true,
      },
    };
  }

  return args.type === 'kubernetes:core/v1:Secret' && args.name === 'nixie-backup'
    ? { props: args.props, opts: { ...args.opts, deleteBeforeReplace: true } }
    : undefined;
}
