import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createImpd } from './index.ts';

async function setupTest() {
  const registrations = new Map<
    string,
    { type: string; id: string | undefined; provider: string | undefined }
  >();

  const inputs = new Map<string, Record<string, unknown>>();

  const inputsSchema = z.record(z.string(), z.unknown());

  await runtime.setMocks(
    {
      newResource: (args) => {
        const state = inputsSchema.parse(args.inputs);

        registrations.set(args.name, { type: args.type, id: args.id, provider: args.provider });
        inputs.set(args.name, state);

        // a Secret's ref carries the generation that impd gave its binding
        const ref =
          args.type === 'impz:index:Secret'
            ? { ref: { name: state['name'], generation: `generation-of-${args.name}` } }
            : {};

        return { id: args.id ?? `${args.name}-id`, state: { ...state, ...ref } };
      },
      call: (args) => inputsSchema.parse(args.inputs),
    },
    'geoff-cloud',
    'test',
  );

  onTestFinished(() => {
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  return { registrations, inputs, createImpd };
}

test('it adopts each secret and token by its name in impd, through the impd provider', async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd({
    token: output('imp_apply-token-for-tests'),
    secretValues: {
      boxxy: output('boxxy-worker-token-for-tests'),
      'boxxy-github-token': output('ghs_boxxy0token0for0tests'),
      'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
      'op-connect': output('connect-token-for-tests'),
      'preview-model': output('sk-ant-model-credential-for-tests'),
      'preview-model-counted': output('sk-ant-model-credential-for-tests'),
      'github-imp-agents': output('ghp_agents0token0for0tests'),
      'linear-imp-agents': output('lin_api_agents_token_for_tests'),
    },
  });

  await Promise.all(impd.tokens.map((token) => resolveOutput(token.id)));

  // a provider reference ends in the provider's ID, which the mocks draw at random
  const provider = expect.toStartWith(
    'urn:pulumi:test::geoff-cloud::pulumi:providers:impz::impd::',
  );

  expect(Object.fromEntries(ctx.registrations)).toStrictEqual({
    impd: { type: 'pulumi:providers:impz', id: '', provider: '' },
    boxxy: { type: 'impz:index:Secret', id: 'boxxy', provider },
    'boxxy-github-token': { type: 'impz:index:Secret', id: 'boxxy-github-token', provider },
    'pepys-telemetry': { type: 'impz:index:Secret', id: 'pepys-telemetry', provider },
    'op-connect': { type: 'impz:index:Secret', id: 'op-connect', provider },
    'preview-model': { type: 'impz:index:Secret', id: 'preview-model', provider },
    'preview-model-counted': { type: 'impz:index:Secret', id: 'preview-model-counted', provider },
    'github-imp-agents': { type: 'impz:index:Secret', id: 'github-imp-agents', provider },
    'linear-imp-agents': { type: 'impz:index:Secret', id: 'linear-imp-agents', provider },
    'atc-cloud': { type: 'impz:index:Token', id: 'atc-cloud', provider },
    nixie: { type: 'impz:index:Token', id: 'nixie', provider },
    preview: { type: 'impz:index:Token', id: 'preview', provider },
    'agent-image-build': { type: 'impz:index:Token', id: 'agent-image-build', provider },
  });
});

test("it points each token's grantable entry at the ref of the secret it names", async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd({
    token: output('imp_apply-token-for-tests'),
    secretValues: {
      boxxy: output('boxxy-worker-token-for-tests'),
      'boxxy-github-token': output('ghs_boxxy0token0for0tests'),
      'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
      'op-connect': output('connect-token-for-tests'),
      'preview-model': output('sk-ant-model-credential-for-tests'),
      'preview-model-counted': output('sk-ant-model-credential-for-tests'),
      'github-imp-agents': output('ghp_agents0token0for0tests'),
      'linear-imp-agents': output('lin_api_agents_token_for_tests'),
    },
  });

  await Promise.all(impd.tokens.map((token) => resolveOutput(token.id)));

  expect(ctx.inputs.get('preview')).toStrictEqual({
    name: 'preview',
    scope: 'manage',
    imps: ['pv-*'],
    grantable: [
      'gh',
      { name: 'preview-model', generation: 'generation-of-preview-model' },
      { name: 'preview-model-counted', generation: 'generation-of-preview-model-counted' },
    ],
  });
});
