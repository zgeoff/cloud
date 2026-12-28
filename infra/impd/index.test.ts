import { expect, onTestFinished, test } from 'bun:test';
import { isSecret, output, runtime } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildMockGithubAppKey } from '../src/test-utils/build-mock-github-app-key.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createImpd } from './index.ts';

async function setupTest() {
  // impd's trust document, as its identity endpoint serves it
  const identityDocument = {
    issuer: 'orchard-host',
    keys: [
      {
        kty: 'EC',
        crv: 'P-256',
        x: 'b3JjaGFyZC1rZXkteC1jb29yZGluYXRlLWZvci10ZXN0',
        y: 'b3JjaGFyZC1rZXkteS1jb29yZGluYXRlLWZvci10ZXN0',
        kid: 'orchard-key',
        alg: 'ES256',
        use: 'sig',
      },
    ],
    retire: [{ kid: 'old-orchard-key', at: 1_800_000_000 }],
  };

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

        if (args.name === 'stickybeak-previews') {
          return {
            id: 'stickybeak-previews',
            state: { ...state, secret: 'imp_orchard-test-value' },
          };
        }

        if (args.name === 'boxxy-reviews') {
          return { id: 'boxxy-reviews', state: { ...state, secret: 'imp_quarry-test-value' } };
        }

        return { id: args.id ?? `${args.name}-id`, state: { ...state, ...ref } };
      },
      call: (args) =>
        args.token === 'impz:index:getIdentityJwks'
          ? { document: identityDocument }
          : inputsSchema.parse(args.inputs),
    },
    'geoff-cloud',
    'test',
  );

  onTestFinished(() => {
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  return { registrations, inputs, createImpd, identityDocument };
}

test('it adopts each secret and token by its name in impd, and creates the imp door, stickybeak and both GitHub App role secrets, through the impd provider', async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd(
    {
      token: output('imp_apply-token-for-tests'),
      secretValues: {
        'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
        stickybeak: output('stickybeak-agent-token-for-tests'),
        'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
        'op-connect': output('connect-token-for-tests'),
        'nixie-preview-model': output('sk-ant-model-credential-for-tests'),
        'github-imp-agents': output('ghp_agents0token0for0tests'),
        'linear-imp-agents': output('lin_api_agents_token_for_tests'),
        'gh-read': output(buildMockGithubAppKey()),
        'gh-build': output(buildMockGithubAppKey()),
      },
      githubApp: { clientID: 'Iv23liOrchardApp' },
    },
    undefined,
  );

  await Promise.all(impd.tokens.map((token) => resolveOutput(token.id)));

  // a provider reference ends in the provider's ID, which the mocks draw at random
  const provider = expect.toStartWith(
    'urn:pulumi:test::geoff-cloud::pulumi:providers:impz::impd::',
  );

  expect(Object.fromEntries(ctx.registrations)).toStrictEqual({
    impd: { type: 'pulumi:providers:impz', id: '', provider: '' },
    'boxxy-imp-door': { type: 'impz:index:Secret', id: '', provider },
    stickybeak: { type: 'impz:index:Secret', id: '', provider },
    'pepys-telemetry': { type: 'impz:index:Secret', id: 'pepys-telemetry', provider },
    'op-connect': { type: 'impz:index:Secret', id: 'op-connect', provider },
    'nixie-preview-model': { type: 'impz:index:Secret', id: '', provider },
    'github-imp-agents': { type: 'impz:index:Secret', id: 'github-imp-agents', provider },
    'linear-imp-agents': { type: 'impz:index:Secret', id: 'linear-imp-agents', provider },
    'gh-read': { type: 'impz:index:Secret', id: '', provider },
    'gh-build': { type: 'impz:index:Secret', id: '', provider },
    'atc-cloud': { type: 'impz:index:Token', id: 'atc-cloud', provider },
    nixie: { type: 'impz:index:Token', id: 'nixie', provider },
    'agent-image-build': { type: 'impz:index:Token', id: 'agent-image-build', provider },
  });
});

test("it points each token's grantable entry at the ref of the secret it names", async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd(
    {
      token: output('imp_apply-token-for-tests'),
      secretValues: {
        'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
        stickybeak: output('stickybeak-agent-token-for-tests'),
        'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
        'op-connect': output('connect-token-for-tests'),
        'nixie-preview-model': output('sk-ant-model-credential-for-tests'),
        'github-imp-agents': output('ghp_agents0token0for0tests'),
        'linear-imp-agents': output('lin_api_agents_token_for_tests'),
        'gh-read': output(buildMockGithubAppKey()),
        'gh-build': output(buildMockGithubAppKey()),
      },
      githubApp: { clientID: 'Iv23liOrchardApp' },
    },
    undefined,
  );

  await Promise.all(impd.tokens.map((token) => resolveOutput(token.id)));

  expect(ctx.inputs.get('atc-cloud')).toStrictEqual({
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
  });
});

test("it returns impd's trust document as JSON in the shape that impz identity jwks prints", async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd(
    {
      token: output('imp_apply-token-for-tests'),
      secretValues: {
        'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
        stickybeak: output('stickybeak-agent-token-for-tests'),
        'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
        'op-connect': output('connect-token-for-tests'),
        'nixie-preview-model': output('sk-ant-model-credential-for-tests'),
        'github-imp-agents': output('ghp_agents0token0for0tests'),
        'linear-imp-agents': output('lin_api_agents_token_for_tests'),
        'gh-read': output(buildMockGithubAppKey()),
        'gh-build': output(buildMockGithubAppKey()),
      },
      githubApp: { clientID: 'Iv23liOrchardApp' },
    },
    undefined,
  );

  const text = await resolveOutput(impd.identityTrustDocument);

  expect(JSON.parse(text)).toStrictEqual(ctx.identityDocument);
});

test("it imports stickybeak's machine image into impd by its ref, pinned, and returns it", async () => {
  const ctx = await setupTest();

  const ref =
    'ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:5555555555555555555555555555555555555555555555555555555555555555';

  const impd = ctx.createImpd(
    {
      token: output('imp_apply-token-for-tests'),
      secretValues: {
        'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
        stickybeak: output('stickybeak-agent-token-for-tests'),
        'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
        'op-connect': output('connect-token-for-tests'),
        'nixie-preview-model': output('sk-ant-model-credential-for-tests'),
        'github-imp-agents': output('ghp_agents0token0for0tests'),
        'linear-imp-agents': output('lin_api_agents_token_for_tests'),
        'gh-read': output(buildMockGithubAppKey()),
        'gh-build': output(buildMockGithubAppKey()),
      },
      githubApp: { clientID: 'Iv23liOrchardApp' },
    },
    ref,
    `oven/bun:1.5.0-slim@sha256:${'a'.repeat(64)}`,
  );

  invariant(impd.nixieModelGuest);

  await resolveOutput(impd.nixieModelGuest.urn);

  const guest = 'nixie-model-guest-aaaaaaaaaaaa';

  expect(ctx.registrations.get(guest)).toMatchObject({
    type: 'impz:index:Image',
    provider: expect.toStartWith('urn:pulumi:test::geoff-cloud::pulumi:providers:impz::impd::'),
  });

  expect(ctx.inputs.get(guest)).toStrictEqual({
    name: guest,
    pinned: true,
    source: { ref: `oven/bun:1.5.0-slim@sha256:${'a'.repeat(64)}` },
  });

  invariant(impd.stickybeakImpd);

  const token = await resolveOutput(impd.stickybeakImpd.token);

  await expect(isSecret(impd.stickybeakImpd.token)).resolves.toBeTrue();

  expect(token).toBe('imp_orchard-test-value');

  expect(ctx.inputs.get('stickybeak-previews')).toStrictEqual({
    name: 'stickybeak-previews',
    grants: [{ scope: 'manage', on: { projects: ['previews'] } }],
    grantable: [{ name: 'nixie-preview-model', generation: 'generation-of-nixie-preview-model' }],
  });

  // the mocks give a resource the program creates no ID, so the test waits on the URN
  await resolveOutput(impd.stickybeakImpd.image.urn);

  expect({
    registration: ctx.registrations.get('stickybeak-machine'),
    inputs: ctx.inputs.get('stickybeak-machine'),
  }).toStrictEqual({
    registration: {
      type: 'impz:index:Image',
      id: '',
      provider: expect.toStartWith('urn:pulumi:test::geoff-cloud::pulumi:providers:impz::impd::'),
    },
    inputs: { name: 'stickybeak-machine', pinned: true, source: { ref } },
  });
});

test("it creates boxxy's token while the stack declares boxxy, managing the reviews project and granting the two model secrets and gh-read alone", async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd(
    {
      token: output('imp_apply-token-for-tests'),
      secretValues: {
        'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
        stickybeak: output('stickybeak-agent-token-for-tests'),
        'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
        'op-connect': output('connect-token-for-tests'),
        'nixie-preview-model': output('sk-ant-model-credential-for-tests'),
        'github-imp-agents': output('ghp_agents0token0for0tests'),
        'linear-imp-agents': output('lin_api_agents_token_for_tests'),
        'gh-read': output(buildMockGithubAppKey()),
        'gh-build': output(buildMockGithubAppKey()),
      },
      githubApp: { clientID: 'Iv23liOrchardApp' },
    },
    undefined,
    undefined,
    true,
  );

  invariant(impd.boxxyImpd);

  const token = await resolveOutput(impd.boxxyImpd.token);

  await expect(isSecret(impd.boxxyImpd.token)).resolves.toBeTrue();

  expect({
    token,
    registration: ctx.registrations.get('boxxy-reviews'),
    inputs: ctx.inputs.get('boxxy-reviews'),
  }).toStrictEqual({
    token: 'imp_quarry-test-value',
    registration: {
      type: 'impz:index:Token',
      id: '',
      provider: expect.toStartWith('urn:pulumi:test::geoff-cloud::pulumi:providers:impz::impd::'),
    },
    inputs: {
      name: 'boxxy-reviews',
      grants: [{ scope: 'manage', on: { projects: ['reviews'] } }],
      grantable: [
        'codex-chatgpt',
        'claude-setup-token',
        { name: 'gh-read', generation: 'generation-of-gh-read' },
      ],
    },
  });
});

test('it creates no token for boxxy while the stack declares none', async () => {
  const ctx = await setupTest();

  const impd = ctx.createImpd(
    {
      token: output('imp_apply-token-for-tests'),
      secretValues: {
        'boxxy-imp-door': output('boxxy-imp-door-filler-for-tests'),
        stickybeak: output('stickybeak-agent-token-for-tests'),
        'pepys-telemetry': output('pepys-telemetry-token-for-tests'),
        'op-connect': output('connect-token-for-tests'),
        'nixie-preview-model': output('sk-ant-model-credential-for-tests'),
        'github-imp-agents': output('ghp_agents0token0for0tests'),
        'linear-imp-agents': output('lin_api_agents_token_for_tests'),
        'gh-read': output(buildMockGithubAppKey()),
        'gh-build': output(buildMockGithubAppKey()),
      },
      githubApp: { clientID: 'Iv23liOrchardApp' },
    },
    undefined,
  );

  await Promise.all(impd.tokens.map((token) => resolveOutput(token.id)));

  expect({
    boxxyImpd: impd.boxxyImpd,
    registered: ctx.registrations.has('boxxy-reviews'),
  }).toStrictEqual({ boxxyImpd: undefined, registered: false });
});
