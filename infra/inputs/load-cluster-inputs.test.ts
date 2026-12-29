import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { Output, isSecret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildMockATCGatewayConfig } from '../src/test-utils/build-mock-atc-gateway-config.ts';
import { buildMockNixieInputs } from '../src/test-utils/build-mock-nixie-inputs.ts';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadClusterInputs } from './load-cluster-inputs.ts';

test('it returns nothing when the stack config leaves the cluster out', () => {
  expect(
    loadClusterInputs(buildStubConfig({ cluster: 'none' }), {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
    }),
  ).toBeUndefined();
});

test("it throws when the stack config's cluster is unset", () => {
  expect(() =>
    loadClusterInputs(buildStubConfig({}), {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
    }),
  ).toThrowWithMessage(Error, 'stack config "cluster" is unset; set it to managed or none');
});

test("it returns the kubeconfig, the Connect credentials and the token of Grafana's MCP server, and no gateway while atcGateway is unset, for a managed cluster", () => {
  expect(
    loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
    }),
  ).toStrictEqual({
    kubeconfig: 'apiVersion: v1',
    onePasswordConnectCredentials: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    grafanaMCPToken: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    grafanaMCPAgentsToken: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    backupWebhookURL: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
  });
});

test('it marks the Connect credentials secret', async () => {
  const inputs = loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
    K3S_KUBECONFIG: 'apiVersion: v1',
    ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
    GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
    GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
    ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
  });

  invariant(inputs !== undefined, 'expected the cluster inputs');

  await expect(isSecret(inputs.onePasswordConnectCredentials)).resolves.toBeTrue();
});

test('it carries the Connect credentials file as given', async () => {
  const inputs = loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
    K3S_KUBECONFIG: 'apiVersion: v1',
    ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
    GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
    GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
    ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
  });

  invariant(inputs !== undefined, 'expected the cluster inputs');

  await expect(resolveOutput(inputs.onePasswordConnectCredentials)).resolves.toBe(
    '{"verifier":{}}',
  );
});

test("it carries the token of Grafana's MCP server as given, as a secret", async () => {
  const inputs = loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
    K3S_KUBECONFIG: 'apiVersion: v1',
    ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
    GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
    GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
    ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
  });

  invariant(inputs !== undefined, 'expected the cluster inputs');

  await expect(isSecret(inputs.grafanaMCPToken)).resolves.toBeTrue();
  await expect(resolveOutput(inputs.grafanaMCPToken)).resolves.toBe('glsa_viewer-token-for-tests');
});

test.each([
  ['unset', {}],
  ['blank', { GRAFANA_MCP_TOKEN: ' ' }],
])("it throws when the token of Grafana's MCP server is %s", (state, env) => {
  expect(() =>
    loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      ...env,
    }),
  ).toThrowWithMessage(
    Error,
    `GRAFANA_MCP_TOKEN is ${state}; Grafana's MCP server reads Grafana with it; run through \`op run --env-file=../.env\``,
  );
});

test("it carries the token of the bug builds' Grafana MCP server as given, as a secret", async () => {
  const inputs = loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
    K3S_KUBECONFIG: 'apiVersion: v1',
    ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
    GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
    GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
    ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
  });

  invariant(inputs !== undefined, 'expected the cluster inputs');

  await expect(isSecret(inputs.grafanaMCPAgentsToken)).resolves.toBeTrue();
  await expect(resolveOutput(inputs.grafanaMCPAgentsToken)).resolves.toBe('caller-token-for-tests');
});

test("it throws when the token of the bug builds' Grafana MCP server is unset", () => {
  expect(() =>
    loadClusterInputs(buildStubConfig({ cluster: 'managed' }), {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
    }),
  ).toThrowWithMessage(
    Error,
    "GRAFANA_MCP_AGENTS_TOKEN is unset; boxxy's bug builds sign in to their Grafana MCP server with it; run through `op run --env-file=../.env`",
  );
});

test('it loads the gateway from the same stack config and environment when atcGateway is set', () => {
  const config = buildMockATCGatewayConfig({
    daemons: {
      geoffcloud: {
        address: '100.69.47.33:8415',
        daemonID: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        acts: 'agent',
      },
    },
    defaultDaemon: 'geoffcloud',
  });

  const stackConfig = buildStubConfig({
    cluster: 'managed',
    atcGateway: JSON.stringify(config),
    atcGatewayOwnerEmail: 'owner@example.test',
  });

  expect(
    loadClusterInputs(stackConfig, {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
      ATC_GATEWAY_TOKEN_GEOFFCLOUD: 'g'.repeat(32),
      GHCR_PULL_USERNAME: 'octo-puller',
      GHCR_PULL_TOKEN: 'ghp_fake0token0for0tests0only0000000000',
    }),
  ).toStrictEqual({
    kubeconfig: 'apiVersion: v1',
    onePasswordConnectCredentials: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    grafanaMCPToken: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    grafanaMCPAgentsToken: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    backupWebhookURL: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
    atcGateway: {
      config,
      secrets: {
        pullCredential: {
          username: 'octo-puller',
          token: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
        },
        tokens: { geoffcloud: expect.toSatisfy((value: unknown) => Output.isInstance(value)) },
        ownerEmail: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
      },
    },
  });
});

test('it checks the Connect credentials before the gateway, so a missing file fails first', () => {
  expect(() =>
    loadClusterInputs(buildStubConfig({ cluster: 'managed', atcGateway: '{"image":"atc"}' }), {
      K3S_KUBECONFIG: 'apiVersion: v1',
    }),
  ).toThrowWithMessage(
    Error,
    'cluster is managed, but ONEPASSWORD_CONNECT_CREDENTIALS is empty; run through `op run --env-file=../.env`',
  );
});

test("it runs nixie's backup in nixie's own backup image, pulled with the gateway's credential", () => {
  const config = buildMockATCGatewayConfig({
    backupImage:
      'ghcr.io/zgeoff/atc-gateway-backup:4.0.0-r1@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    daemons: { geoffcloud: {} },
    defaultDaemon: 'geoffcloud',
  });

  const nixie = buildMockNixieInputs();

  const inputs = loadClusterInputs(
    buildStubConfig({
      cluster: 'managed',
      atcGateway: JSON.stringify(config),
      atcGatewayOwnerEmail: 'owner@example.test',
      nixie: JSON.stringify({
        ...nixie.config,
        backupImage:
          'ghcr.io/zgeoff/nixie-backup:0.1.0@sha256:5e0c1d5f3c7e2a9b8d4f6a1c3e5b7d9f0a2c4e6b8d0f1a3c5e7b9d1f3a5c7e9b',
        hostname: 'nixie.geoff.cloud',
      }),
    }),
    {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
      ATC_GATEWAY_TOKEN_GEOFFCLOUD: 'g'.repeat(32),
      GHCR_PULL_USERNAME: 'octo-puller',
      GHCR_PULL_TOKEN: 'ghp_fake0token0for0tests0only0000000000',
      NIXIE_IMPORTED_CLAIM_UID: nixie.importedClaimUID,
      NIXIE_V2_ROOT_KEY: Buffer.alloc(32).toString('base64'),
      NIXIE_V2_OWNER_NAME: 'Fixture',
      NIXIE_V2_CAPSOLVER_KEY: 'fixture',
      NIXIE_IMPD_TOKEN: 'fixture',
      CLOUDFLARE_API_TOKEN: 'cf-token',
      NIXIE_V2_RESTIC_PASSWORD: 'p'.repeat(32),
      NIXIE_V2_KEY_RESTIC_PASSWORD: 'k'.repeat(32),
      NIXIE_R2_ACCESS_KEY_ID: 'a'.repeat(32),
      NIXIE_R2_SECRET_ACCESS_KEY: 's'.repeat(64),
      NIXIE_R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      NIXIE_R2_BUCKET: 'nixie-backups',
    },
  );

  expect(inputs?.atcGateway?.secrets.pullCredential).toStrictEqual({
    username: 'octo-puller',
    token: expect.toSatisfy((value: unknown) => Output.isInstance(value)),
  });

  expect(inputs?.nixie?.backup?.pullCredential).toBe(inputs?.atcGateway?.secrets.pullCredential);

  expect(inputs?.nixie?.backup?.image).toBe(
    'ghcr.io/zgeoff/nixie-backup:0.1.0@sha256:5e0c1d5f3c7e2a9b8d4f6a1c3e5b7d9f0a2c4e6b8d0f1a3c5e7b9d1f3a5c7e9b',
  );
});

test("it runs the files service's backup in the gateway's backup image", () => {
  const config = buildMockATCGatewayConfig({
    backupImage:
      'ghcr.io/zgeoff/atc-gateway-backup:4.0.0-r1@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    daemons: { geoffcloud: {} },
    defaultDaemon: 'geoffcloud',
  });

  const inputs = loadClusterInputs(
    buildStubConfig({
      cluster: 'managed',
      atcGateway: JSON.stringify(config),
      atcGatewayOwnerEmail: 'owner@example.test',
      files: JSON.stringify({
        image:
          'ghcr.io/zgeoff/cloud-files:0123456@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        hostname: 'files.geoff.cloud',
        agentTokenDigests: {
          nixie: '1111111111111111111111111111111111111111111111111111111111111111',
        },
      }),
    }),
    {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
      ATC_GATEWAY_TOKEN_GEOFFCLOUD: 'g'.repeat(32),
      GHCR_PULL_USERNAME: 'octo-puller',
      GHCR_PULL_TOKEN: 'ghp_fake0token0for0tests0only0000000000',
      FILES_OWNER_TOKEN: 'owner-token-for-tests',
      FILES_RESTIC_PASSWORD: 'p'.repeat(32),
      FILES_R2_ACCESS_KEY_ID: 'a'.repeat(32),
      FILES_R2_SECRET_ACCESS_KEY: 's'.repeat(64),
      FILES_R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      FILES_R2_BUCKET: 'backups',
    },
  );

  expect(inputs?.files?.backup?.image).toBe(
    'ghcr.io/zgeoff/atc-gateway-backup:4.0.0-r1@sha256:2222222222222222222222222222222222222222222222222222222222222222',
  );
});

test("it runs the boxxy server's backup in the gateway's backup image", () => {
  const config = buildMockATCGatewayConfig({
    backupImage:
      'ghcr.io/zgeoff/atc-gateway-backup:4.0.0-r1@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    daemons: { geoffcloud: {} },
    defaultDaemon: 'geoffcloud',
  });

  const inputs = loadClusterInputs(
    buildStubConfig({
      cluster: 'managed',
      atcGateway: JSON.stringify(config),
      atcGatewayOwnerEmail: 'owner@example.test',
      boxxy: JSON.stringify({
        image:
          'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444',
        tailnetHostname: 'boxxy-api.geoff.cloud',
        repos: ['acme/widgets'],
      }),
    }),
    {
      K3S_KUBECONFIG: 'apiVersion: v1',
      ONEPASSWORD_CONNECT_CREDENTIALS: '{"verifier":{}}',
      GRAFANA_MCP_TOKEN: 'glsa_viewer-token-for-tests',
      GRAFANA_MCP_AGENTS_TOKEN: 'caller-token-for-tests',
      ALERT_BACKUP_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
      ATC_GATEWAY_TOKEN_GEOFFCLOUD: 'g'.repeat(32),
      GHCR_PULL_USERNAME: 'octo-puller',
      GHCR_PULL_TOKEN: 'ghp_fake0token0for0tests0only0000000000',
      BOXXY_OWNER_TOKEN: 'owner-token-for-tests',
      BOXXY_LEAD_AGENT_TOKEN: 'lead-agent-token-for-tests',
      BOXXY_DEPLOY_TOKEN: 'deploy-token-for-tests',
      BOXXY_GITHUB_APP_ID: '424242',

      // made here, so the repo holds no private key
      BOXXY_GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', {
        modulusLength: 1024,
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      }).privateKey,
      ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID: 'Iv23liOrchardApp',
      ZGEOFF_AGENTS_GITHUB_APP_INSTALLATION_ID: '81234567',
      ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY: 'read-app-key-for-tests',
      PEPYS_BOXXY_TOKEN: 'quay-ingest-token',
      BOXXY_ATC_TOKEN: `atcs_${'b'.repeat(40)}`,
      NOSLOP_GITHUB_APP_ID: '737373',
      NOSLOP_GITHUB_APP_PRIVATE_KEY: 'noslop-key-for-tests',
      NOSLOP_GITHUB_APP_INSTALLATION_ID: '818181',
      BOXXY_RESTIC_PASSWORD: 'p'.repeat(32),
      BOXXY_R2_ACCESS_KEY_ID: 'a'.repeat(32),
      BOXXY_R2_SECRET_ACCESS_KEY: 's'.repeat(64),
      BOXXY_R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      BOXXY_R2_BUCKET: 'backups',
    },
  );

  expect(inputs?.boxxy?.backup?.image).toBe(
    'ghcr.io/zgeoff/atc-gateway-backup:4.0.0-r1@sha256:2222222222222222222222222222222222222222222222222222222222222222',
  );
});
