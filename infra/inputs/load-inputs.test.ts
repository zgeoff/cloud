import { expect, test } from 'bun:test';
import { isSecret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadInputs } from './load-inputs.ts';

test('it returns the account ID, hostOnTailnet off and no cluster for a bare stack', () => {
  expect(
    loadInputs(buildStubConfig({ cluster: 'none' }), {
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    }),
  ).toStrictEqual({
    accountID: '0123456789abcdef0123456789abcdef',
    hostOnTailnet: false,
  });
});

test('it reads hostOnTailnet from the stack config', () => {
  expect(
    loadInputs(buildStubConfig({ cluster: 'none', hostOnTailnet: 'true' }), {
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    }).hostOnTailnet,
  ).toBeTrue();
});

test('it throws a clear error when CLOUDFLARE_ACCOUNT_ID is blank', () => {
  expect(() =>
    loadInputs(buildStubConfig({ cluster: 'none' }), { CLOUDFLARE_ACCOUNT_ID: '' }),
  ).toThrowWithMessage(
    Error,
    'CLOUDFLARE_ACCOUNT_ID is blank; run through `op run --env-file=../.env`',
  );
});

test('it gives a managed cluster the backup webhook URL as a secret', async () => {
  const inputs = loadInputs(buildStubConfig({ cluster: 'managed' }), {
    CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    K3S_KUBECONFIG: 'apiVersion: v1',
    ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
    GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
    GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
    ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
  });

  invariant(inputs.cluster);

  expect({
    url: await resolveOutput(inputs.cluster.backupWebhookURL),
    secret: await isSecret(inputs.cluster.backupWebhookURL),
  }).toStrictEqual({ url: 'https://discord.com/api/webhooks/1/abc', secret: true });
});

test('it throws when a managed cluster has no backup webhook URL', () => {
  expect(() =>
    loadInputs(buildStubConfig({ cluster: 'managed' }), {
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
    }),
  ).toThrowWithMessage(Error, /ALERT_BACKUP_WEBHOOK_URL/u);
});
