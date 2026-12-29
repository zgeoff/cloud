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
        { name: 'stickybeak', generation: 'generation-of-stickybeak' },
      ],
    },
    {
      name: 'nixie',
      scope: 'manage',
      imps: ['nixie-*'],
      imageRefPrefix: 'ghcr.io/zgeoff/nixie-',
    },
    { name: 'agent-image-build', scope: 'manage' },
  ]);
});
