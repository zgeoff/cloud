import type { TokenArgs } from '@impz/pulumi';
import type { Input } from '@pulumi/pulumi';
import type { ImpdSecretName } from '../inputs/index.ts';

type SecretRef = Input<{ readonly name: Input<string>; readonly generation: Input<string> }>;

type ImpdTokenSpec = TokenArgs & { readonly name: string };

// A change to a token's scope or imps replaces it, and each holder of the old one fails. A ref, in
// place of a name, carries a rebind of the secret to the token in the same apply.
export function buildImpdTokenSpecs(getRef: (name: ImpdSecretName) => SecretRef): ImpdTokenSpec[] {
  return [
    {
      // the atc daemon's token: glm, each secret that an auth profile of the daemon names in
      // nixos/hosts/geoffcloud/configuration.nix, and stickybeak's, for the agents' sessions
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
        getRef('gh-read'),
        getRef('gh-build'),
        'codex-chatgpt',
        'files-upload',
        getRef('stickybeak'),
      ],
    },
    {
      name: 'nixie',
      scope: 'manage',
      imps: ['nixie-*'],
      imageRefPrefix: 'ghcr.io/zgeoff/nixie-',
    },
    { name: 'agent-image-build', scope: 'manage' },
  ];
}
