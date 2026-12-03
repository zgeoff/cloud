import type { TokenArgs } from '@impz/pulumi';
import type { Input } from '@pulumi/pulumi';
import type { ImpdSecretName } from '../inputs/index.ts';

type SecretRef = Input<{ readonly name: Input<string>; readonly generation: Input<string> }>;

type ImpdTokenSpec = TokenArgs & { readonly name: string };

// A change to a token's scope or imps replaces it, and each holder of the old one fails. A ref, in
// place of a name, carries a rebind of the secret to the token in the same apply.
export function buildImpdTokenSpecs(
  getRef: (name: ImpdSecretName) => SecretRef,
  nixieModelSecretNames: readonly string[],
): ImpdTokenSpec[] {
  return [
    {
      // the atc daemon's token: glm, then each secret that an auth profile of the daemon names in
      // nixos/hosts/geoffcloud/configuration.nix
      name: 'atc-cloud',
      scope: 'manage',
      imps: ['harness-*'],
      grantable: [
        'glm',
        'claude-setup-token',
        getRef('github-imp-agents'),
        getRef('linear-imp-agents'),
        getRef('op-connect'),
        getRef('pepys-telemetry'),
        getRef('boxxy'),
        getRef('boxxy-github-token'),
        'codex-chatgpt',
      ],
    },
    {
      name: 'nixie',
      scope: 'manage',
      imps: ['nixie-*'],
      grantable: [...nixieModelSecretNames],
      imageRefPrefix: 'ghcr.io/zgeoff/nixie-',
    },
    {
      name: 'preview',
      scope: 'manage',
      imps: ['pv-*'],
      grantable: ['gh', getRef('preview-model'), getRef('preview-model-counted')],
    },
    { name: 'agent-image-build', scope: 'manage' },
  ];
}
