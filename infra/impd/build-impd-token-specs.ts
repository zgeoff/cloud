import type { TokenArgs } from '@impz/pulumi';
import type { Input } from '@pulumi/pulumi';
import type { ImpdSecretName } from '../inputs/index.ts';

type SecretRef = Input<{ readonly name: Input<string>; readonly generation: Input<string> }>;

type ImpdTokenSpec = TokenArgs & { readonly name: string };

// The model secrets nixie's token may grant, as impd lists them, kept by hand. The profiles in
// deploy/nixie/config.yaml name a different set, and an apply that changed impd's list would
// remove grants from nixie's imps
const nixieModelSecretNames = [
  'nixie-model-4503152aa265981b73d',
  'nixie-model-a1ecfb57a151c21544e',
  'nixie-model-738887a7679ecd3d512',
  'nixie-model-f31b907d980f16fa5ea',
  'nixie-model-1483c7280d10233e578',
  'nixie-model-a90fb16369e20f1e269',
  'nixie-model-1c2045af27b4382012d',
  'nixie-model-f904cb3027115502b42',
  'nixie-model-745b9fb059ffd8dc494',
  'nixie-model-1f22c2567f153473def',
  'nixie-model-8a0f95b67b29c338287',
  'nixie-model-68ec85df7e7b05230e1',
  'nixie-model-9de315bd8a5f6216427',
  'nixie-model-c3cc787b9b271be6daa',
  'nixie-model-b871453d6928a2b2cc3',
  'nixie-model-01f779ee57610ac1c67',
  'nixie-model-0b7efb130c730ba18dc',
  'nixie-model-16fb703b2bea90b939d',
  'nixie-model-fac6cf0bb4d2ba6fc39',
  'nixie-model-266824830e99707afad',
  'nixie-model-5d7cd83107f0ccd3eb5',
  'nixie-model-709d52c40d5e7698da8',
  'nixie-model-68083b79b69cb84ca02',
  'nixie-model-aed2940e98589ec609c',
  'nixie-model-ec71464646636f257fb',
  'nixie-model-cd392d4737fe7ebd639',
  'nixie-model-14a585dc0fb674cc899',
  'nixie-model-1fe11bf3daaf474c4b7',
  'nixie-model-d899eca10b8d6ed74ce',
  'nixie-model-e39dbb99c0a45473de4',
];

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
      grantable: [...nixieModelSecretNames],
      imageRefPrefix: 'ghcr.io/zgeoff/nixie-',
    },
    {
      name: 'preview',
      scope: 'manage',
      imps: ['pv-*'],
      grantable: ['gh', getRef('preview-model-counted')],
    },
    { name: 'agent-image-build', scope: 'manage' },
  ];
}
