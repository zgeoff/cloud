import { expect, test } from 'bun:test';
import { buildImpdTokenSpecs } from './build-impd-token-specs.ts';

test("it declares each token with impd's scope, imps and image ref prefix, and a ref for each grantable secret the program owns", () => {
  expect(
    buildImpdTokenSpecs((name) => ({ name, generation: `generation-of-${name}` })),
  ).toStrictEqual([
    {
      name: 'atc-cloud',
      scope: 'manage',
      imps: ['harness-*'],
      grantable: [
        'glm',
        'claude-setup-token',
        { name: 'github-imp-agents', generation: 'generation-of-github-imp-agents' },
        { name: 'linear-imp-agents', generation: 'generation-of-linear-imp-agents' },
        { name: 'op-connect', generation: 'generation-of-op-connect' },
        { name: 'pepys-telemetry', generation: 'generation-of-pepys-telemetry' },
        { name: 'gh-read', generation: 'generation-of-gh-read' },
        { name: 'gh-build', generation: 'generation-of-gh-build' },
        'codex-chatgpt',
        'files-upload',
      ],
    },
    {
      name: 'nixie',
      scope: 'manage',
      imps: ['nixie-*'],
      grantable: [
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
      ],
      imageRefPrefix: 'ghcr.io/zgeoff/nixie-',
    },
    {
      name: 'preview',
      scope: 'manage',
      imps: ['pv-*'],
      grantable: [
        'gh',
        { name: 'preview-model-counted', generation: 'generation-of-preview-model-counted' },
      ],
    },
    { name: 'agent-image-build', scope: 'manage' },
  ]);
});
