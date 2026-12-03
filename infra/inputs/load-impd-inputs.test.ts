import { expect, test } from 'bun:test';
import { isSecret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadImpdInputs } from './load-impd-inputs.ts';

test('it returns nothing while the stack config leaves impd out', () => {
  expect(
    loadImpdInputs(buildStubConfig({}), { IMPD_TOKEN: 'imp_apply-token-for-tests' }),
  ).toStrictEqual({});
});

test("it reads each secret's value from its variable, trimmed, with the model credential behind both preview secrets", async () => {
  const inputs = loadImpdInputs(buildStubConfig({ impd: 'true' }), {
    IMPD_TOKEN: 'imp_apply-token-for-tests\n',
    BOXXY_WORKER_TOKEN: 'boxxy-worker-token-for-tests',
    BOXXY_GITHUB_TOKEN: 'ghs_boxxy0token0for0tests',
    PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
    ONEPASSWORD_CONNECT_TOKEN: ' connect-token-for-tests ',
    NIXIE_MODEL_CREDENTIAL: 'sk-ant-model-credential-for-tests\n',
    GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
    LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
  });

  invariant(inputs.impd !== undefined, 'stack config impd is true');

  const values = inputs.impd.secretValues;

  const resolved = await Promise.all([
    resolveOutput(inputs.impd.token),
    resolveOutput(values.boxxy),
    resolveOutput(values['boxxy-github-token']),
    resolveOutput(values['pepys-telemetry']),
    resolveOutput(values['op-connect']),
    resolveOutput(values['preview-model']),
    resolveOutput(values['preview-model-counted']),
    resolveOutput(values['github-imp-agents']),
    resolveOutput(values['linear-imp-agents']),
  ]);

  expect(resolved).toStrictEqual([
    'imp_apply-token-for-tests',
    'boxxy-worker-token-for-tests',
    'ghs_boxxy0token0for0tests',
    'pepys-telemetry-token-for-tests',
    'connect-token-for-tests',
    'sk-ant-model-credential-for-tests',
    'sk-ant-model-credential-for-tests',
    'ghp_agents0token0for0tests',
    'lin_api_agents_token_for_tests',
  ]);
});

test('it marks the token and each value secret', async () => {
  const inputs = loadImpdInputs(buildStubConfig({ impd: 'true' }), {
    IMPD_TOKEN: 'imp_apply-token-for-tests',
    BOXXY_WORKER_TOKEN: 'boxxy-worker-token-for-tests',
    BOXXY_GITHUB_TOKEN: 'ghs_boxxy0token0for0tests',
    PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
    ONEPASSWORD_CONNECT_TOKEN: 'connect-token-for-tests',
    NIXIE_MODEL_CREDENTIAL: 'sk-ant-model-credential-for-tests',
    GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
    LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
  });

  invariant(inputs.impd !== undefined, 'stack config impd is true');

  const secrecy = await Promise.all(
    [inputs.impd.token, ...Object.values(inputs.impd.secretValues)].map((value) => isSecret(value)),
  );

  expect(secrecy).toStrictEqual([true, true, true, true, true, true, true, true, true]);
});

test('it throws a clear error when impd is on and IMPD_TOKEN is unset', () => {
  expect(() => loadImpdInputs(buildStubConfig({ impd: 'true' }), {})).toThrowWithMessage(
    Error,
    'IMPD_TOKEN is unset; the impd group needs it while stack config "impd" is true',
  );
});

test('it throws a clear error when impd is on and a secret variable is unset', () => {
  expect(() =>
    loadImpdInputs(buildStubConfig({ impd: 'true' }), {
      IMPD_TOKEN: 'imp_apply-token-for-tests',
      BOXXY_WORKER_TOKEN: 'boxxy-worker-token-for-tests',
      BOXXY_GITHUB_TOKEN: 'ghs_boxxy0token0for0tests',
      PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
      ONEPASSWORD_CONNECT_TOKEN: 'connect-token-for-tests',
      GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
      LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
    }),
  ).toThrowWithMessage(
    Error,
    'NIXIE_MODEL_CREDENTIAL is unset; the impd group needs it while stack config "impd" is true',
  );
});
