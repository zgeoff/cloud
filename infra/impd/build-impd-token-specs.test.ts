import { expect, test } from 'bun:test';
import { buildImpdTokenSpecs } from './build-impd-token-specs.ts';

test("it declares each token with impd's scope, imps and image ref prefix, and a ref for each grantable secret the program owns", () => {
  expect(
    buildImpdTokenSpecs(
      (name) => ({ name, generation: `generation-of-${name}` }),
      ['nixie-model-b295c81bbaa9d19ea38', 'nixie-model-6382d843c512c9dd4f7'],
    ),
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
        { name: 'boxxy', generation: 'generation-of-boxxy' },
        { name: 'boxxy-github-token', generation: 'generation-of-boxxy-github-token' },
        'codex-chatgpt',
      ],
    },
    {
      name: 'nixie',
      scope: 'manage',
      imps: ['nixie-*'],
      grantable: ['nixie-model-b295c81bbaa9d19ea38', 'nixie-model-6382d843c512c9dd4f7'],
      imageRefPrefix: 'ghcr.io/zgeoff/nixie-',
    },
    {
      name: 'preview',
      scope: 'manage',
      imps: ['pv-*'],
      grantable: [
        'gh',
        { name: 'preview-model', generation: 'generation-of-preview-model' },
        { name: 'preview-model-counted', generation: 'generation-of-preview-model-counted' },
      ],
    },
    { name: 'agent-image-build', scope: 'manage' },
  ]);
});
