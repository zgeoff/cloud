import { expect, test } from 'bun:test';
import { isSecret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildMockGithubAppKey } from '../src/test-utils/build-mock-github-app-key.ts';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadImpdInputs } from './load-impd-inputs.ts';

test('it returns nothing while the stack config leaves impd out', () => {
  expect(
    loadImpdInputs(buildStubConfig({}), { IMPD_TOKEN: 'imp_apply-token-for-tests' }),
  ).toStrictEqual({});
});

test("it reads each secret's value from its variable, trimmed, with the App's key behind both GitHub App roles", async () => {
  const key = buildMockGithubAppKey();

  const inputs = loadImpdInputs(buildStubConfig({ impd: 'true' }), {
    IMPD_TOKEN: 'imp_apply-token-for-tests\n',
    IMPD_HOME_TOKEN: ' orchard-runner ',
    GRAFANA_MCP_AGENTS_TOKEN: ' orchard-metrics ',
    BOXXY_IMP_DOOR_TOKEN: 'boxxy-imp-door-filler-for-tests ',
    STICKYBEAK_AGENT_TOKEN: 'stickybeak-agent-token-for-tests\n',
    PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
    ONEPASSWORD_CONNECT_TOKEN: ' connect-token-for-tests ',
    NIXIE_MODEL_CREDENTIAL: 'sk-ant-model-credential-for-tests\n',
    GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
    LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
    ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID: 'Iv23liOrchardApp',
    ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY: `${key}\n`,
  });

  invariant(inputs.impd !== undefined, 'stack config impd is true');

  const values = inputs.impd.secretValues;

  const resolved = await Promise.all([
    resolveOutput(inputs.impd.token),
    resolveOutput(inputs.impd.homeToken),
    resolveOutput(inputs.impd.grafanaToken),
    resolveOutput(values['boxxy-imp-door']),
    resolveOutput(values.stickybeak),
    resolveOutput(values['pepys-telemetry']),
    resolveOutput(values['op-connect']),
    resolveOutput(values['nixie-preview-model']),
    resolveOutput(values['github-imp-agents']),
    resolveOutput(values['linear-imp-agents']),
    resolveOutput(values['gh-read']),
    resolveOutput(values['gh-build']),
  ]);

  expect(resolved).toStrictEqual([
    'imp_apply-token-for-tests',
    'orchard-runner',
    'orchard-metrics',
    'boxxy-imp-door-filler-for-tests',
    'stickybeak-agent-token-for-tests',
    'pepys-telemetry-token-for-tests',
    'connect-token-for-tests',
    'sk-ant-model-credential-for-tests',
    'ghp_agents0token0for0tests',
    'lin_api_agents_token_for_tests',
    key,
    key,
  ]);
});

test("it reads the GitHub App's client ID, trimmed, as a plain string", () => {
  const inputs = loadImpdInputs(buildStubConfig({ impd: 'true' }), {
    IMPD_TOKEN: 'imp_apply-token-for-tests',
    IMPD_HOME_TOKEN: ' orchard-runner ',
    GRAFANA_MCP_AGENTS_TOKEN: ' orchard-metrics ',
    BOXXY_IMP_DOOR_TOKEN: 'boxxy-imp-door-filler-for-tests',
    STICKYBEAK_AGENT_TOKEN: 'stickybeak-agent-token-for-tests\n',
    PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
    ONEPASSWORD_CONNECT_TOKEN: 'connect-token-for-tests',
    NIXIE_MODEL_CREDENTIAL: 'sk-ant-model-credential-for-tests',
    GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
    LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
    ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID: ' Iv23liOrchardApp\n',
    ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY: buildMockGithubAppKey(),
  });

  invariant(inputs.impd !== undefined, 'stack config impd is true');

  expect(inputs.impd.githubApp).toStrictEqual({ clientID: 'Iv23liOrchardApp' });
});

test('it marks the token and each value secret', async () => {
  const inputs = loadImpdInputs(buildStubConfig({ impd: 'true' }), {
    IMPD_TOKEN: 'imp_apply-token-for-tests',
    IMPD_HOME_TOKEN: ' orchard-runner ',
    GRAFANA_MCP_AGENTS_TOKEN: ' orchard-metrics ',
    BOXXY_IMP_DOOR_TOKEN: 'boxxy-imp-door-filler-for-tests ',
    STICKYBEAK_AGENT_TOKEN: 'stickybeak-agent-token-for-tests\n',
    PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
    ONEPASSWORD_CONNECT_TOKEN: 'connect-token-for-tests',
    NIXIE_MODEL_CREDENTIAL: 'sk-ant-model-credential-for-tests',
    GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
    LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
    ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID: 'Iv23liOrchardApp',
    ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY: buildMockGithubAppKey(),
  });

  invariant(inputs.impd !== undefined, 'stack config impd is true');

  const secrecy = await Promise.all(
    [
      inputs.impd.token,
      inputs.impd.homeToken,
      inputs.impd.grafanaToken,
      ...Object.values(inputs.impd.secretValues),
    ].map((value) => isSecret(value)),
  );

  expect(secrecy).toStrictEqual([
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
});

test('it throws a clear error when impd is on and IMPD_TOKEN is unset', () => {
  expect(() => loadImpdInputs(buildStubConfig({ impd: 'true' }), {})).toThrowWithMessage(
    Error,
    'IMPD_TOKEN is unset; the impd group needs it while stack config "impd" is true',
  );
});

test.each([
  'IMPD_HOME_TOKEN',
  'GRAFANA_MCP_AGENTS_TOKEN',
  'NIXIE_MODEL_CREDENTIAL',
  'ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID',
  'ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY',
])('it throws a clear error when impd is on and %s is unset', (variable) => {
  const { [variable]: _, ...env } = {
    IMPD_TOKEN: 'imp_apply-token-for-tests',
    IMPD_HOME_TOKEN: ' orchard-runner ',
    GRAFANA_MCP_AGENTS_TOKEN: ' orchard-metrics ',
    BOXXY_IMP_DOOR_TOKEN: 'boxxy-imp-door-filler-for-tests',
    STICKYBEAK_AGENT_TOKEN: 'stickybeak-agent-token-for-tests\n',
    PEPYS_TELEMETRY_TOKEN: 'pepys-telemetry-token-for-tests',
    ONEPASSWORD_CONNECT_TOKEN: 'connect-token-for-tests',
    NIXIE_MODEL_CREDENTIAL: 'sk-ant-model-credential-for-tests',
    GITHUB_IMP_AGENTS_TOKEN: 'ghp_agents0token0for0tests',
    LINEAR_IMP_AGENTS_TOKEN: 'lin_api_agents_token_for_tests',
    ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID: 'Iv23liOrchardApp',
    ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY: buildMockGithubAppKey(),
  };

  expect(() => loadImpdInputs(buildStubConfig({ impd: 'true' }), env)).toThrowWithMessage(
    Error,
    `${variable} is unset; the impd group needs it while stack config "impd" is true`,
  );
});
