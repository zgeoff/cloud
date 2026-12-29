import { expect, test } from 'bun:test';
import { Output, isSecret, output } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildGrafanaMCPAgentsSecretArgs } from './build-grafana-mcp-agents-secret-args.ts';

test('it holds each token under its own key and leaves the name to Pulumi, so a new token gets a new Secret', () => {
  const namespace = output('observability');

  const args = buildGrafanaMCPAgentsSecretArgs(namespace, {
    viewer: output('glsa_viewer-token-for-tests'),
    caller: output('caller-token-for-tests'),
  });

  expect(args).toStrictEqual({
    metadata: { namespace },
    stringData: {
      'viewer-token': expect.toSatisfy((value: unknown) => Output.isInstance(value)),
      'caller-token': expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    },
  });
});

test.each([
  ['viewer-token', 'glsa_viewer-token-for-tests'],
  ['caller-token', 'caller-token-for-tests'],
] as const)(
  'it marks the %s secret, even when the caller passes a plain one',
  async (key, token) => {
    const args = buildGrafanaMCPAgentsSecretArgs(output('observability'), {
      viewer: output('glsa_viewer-token-for-tests'),
      caller: output('caller-token-for-tests'),
    });

    await expect(isSecret(args.stringData[key])).resolves.toBeTrue();
    await expect(resolveOutput(args.stringData[key])).resolves.toBe(token);
  },
);
