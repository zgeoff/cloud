import { expect, test } from 'bun:test';
import { Output, isSecret, output } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildGrafanaMCPSecretArgs } from './build-grafana-mcp-secret-args.ts';

test('it holds the token under its key and leaves the name to Pulumi, so a new token gets a new Secret', () => {
  const namespace = output('observability');

  expect(buildGrafanaMCPSecretArgs(namespace, output('glsa_viewer-token-for-tests'))).toStrictEqual(
    {
      metadata: { namespace },
      stringData: { token: expect.toSatisfy((value: unknown) => Output.isInstance(value)) },
    },
  );
});

test('it marks the token secret, even when the caller passes a plain one', async () => {
  const args = buildGrafanaMCPSecretArgs(
    output('observability'),
    output('glsa_viewer-token-for-tests'),
  );

  await expect(isSecret(args.stringData.token)).resolves.toBeTrue();
  await expect(resolveOutput(args.stringData.token)).resolves.toBe('glsa_viewer-token-for-tests');
});
