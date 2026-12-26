import { expect, onTestFinished, test } from 'bun:test';
import type { Resource } from '@pulumi/pulumi';
import { ComponentResource, output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createCluster, createClusterProvider } from './index.ts';

async function setupTest() {
  const stub = buildStubResourceMocks([], {
    'acme:index/certificate:Certificate::nixie': {
      certificatePem: 'leaf-pem',
      issuerPem: 'issuer-pem',
    },
    'acme:index/certificate:Certificate::stickybeak-tailnet': {
      certificatePem: 'leaf-pem',
      issuerPem: 'issuer-pem',
    },
    'kubernetes:core/v1:Secret::nixie-secrets': {
      metadata: { name: 'nixie-secrets-5e6f7a8b', namespace: 'nixie' },
    },
    'kubernetes:core/v1:Secret::nixie-sandbox-images-secrets': {
      metadata: { name: 'nixie-sandbox-images-secrets-1a2b3c4d', namespace: 'nixie' },
    },
    'kubernetes:core/v1:Secret::stickybeak-config': {
      metadata: { name: 'stickybeak-config-9c0d1e2f', namespace: 'stickybeak' },
    },
  });

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') });

  // stickybeak's tailnet route goes through nixie's Traefik, so the cluster needs nixie beside it
  const deploy = (stickybeakMachineImage: Resource | undefined) =>
    createCluster(cluster, {
      onePasswordConnect: { credentials: output('{}') },
      nixie: {
        config: {
          image:
            'ghcr.io/zgeoff/nixie:0.43.0@sha256:06d8802f4aac382106d53be0915887e86e36c6960e2404e19af6611a4c01b309',
          webImage:
            'ghcr.io/zgeoff/nixie-web:0.43.0@sha256:1111111111111111111111111111111111111111111111111111111111111111',
          hostname: 'chat.example.test',
        },
        secrets: {
          ageHostKey: output('AGE-SECRET-KEY-FAKE0FOR0TESTS'),
          definitionsDeployKey: output('fake-deploy-key'),
          dnsToken: output('fake-dns-token'),
        },
      },
      stickybeak: {
        config: {
          image:
            'ghcr.io/zgeoff/stickybeak:0.1.0@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          machineImage:
            'ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:5555555555555555555555555555555555555555555555555555555555555555',
          hostname: 'stickybeak.geoff.cloud',
          repos: [{ name: 'acme/widgets' }],
        },
        secrets: {
          tokenHashes: { owner: output('a'.repeat(64)), agents: output('b'.repeat(64)) },
          githubApp: {
            clientID: output('Iv23liOrchardApp'),
            privateKey: output('app-key-for-tests'),
            webhookSecret: output('webhook-secret-for-tests'),
          },
        },
      },
      ...(stickybeakMachineImage === undefined
        ? {}
        : {
            stickybeakImpd: {
              image: stickybeakMachineImage,
              token: output('imp_previews-token-for-tests'),
            },
          }),
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    });

  return { stub, deploy };
}

test('it mounts one Secret with the config and each file it names into the pod, by the name Pulumi gives it', async () => {
  const ctx = await setupTest();

  ctx.deploy(new ComponentResource('test:index:Image', 'stickybeak-machine'));

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::stickybeak');

  // the mock keeps a secret value under `value`, beside Pulumi's secret signature
  const unknownRecord = z.record(z.string(), z.unknown());
  const stringRecord = z.record(z.string(), z.string());

  const secretSchema = z.object({
    metadata: unknownRecord,
    stringData: z.object({ value: stringRecord }),
  });

  const secret = secretSchema.parse(
    ctx.stub.inputs.get('kubernetes:core/v1:Secret::stickybeak-config'),
  );

  const files = secret.stringData.value;
  const spec = ctx.stub.inputs.get('kubernetes:apps/v1:StatefulSet::stickybeak')?.['spec'];

  expect(secret.metadata).toStrictEqual({ namespace: 'stickybeak' });

  expect(files).toStrictEqual({
    'stickybeak.yaml': expect.toInclude('"appClientID": "Iv23liOrchardApp"'),
    'github-app-key.pem': 'app-key-for-tests',
    'webhook-secret': 'webhook-secret-for-tests',
    'impz-token': 'imp_previews-token-for-tests',
  });

  expect(spec).toMatchObject({
    template: {
      spec: {
        volumes: [
          { name: 'tmp' },
          { name: 'config', secret: { secretName: 'stickybeak-config-9c0d1e2f' } },
        ],
      },
    },
  });
});

test("it serves the API on its tailnet name through nixie's Traefik, and returns the webhook listener's in-cluster URL", async () => {
  const ctx = await setupTest();

  const workloads = ctx.deploy(new ComponentResource('test:index:Image', 'stickybeak-machine'));

  if (
    workloads.stickybeakTailnetURL === undefined ||
    workloads.stickybeakWebhookServiceURL === undefined
  ) {
    throw new Error('the cluster returned no stickybeak route');
  }

  const [tailnetURL, webhookServiceURL] = await Promise.all([
    resolveOutput(workloads.stickybeakTailnetURL),
    resolveOutput(workloads.stickybeakWebhookServiceURL),
  ]);

  const ingressKey = 'kubernetes:networking.k8s.io/v1:Ingress::stickybeak-tailnet';
  const specSchema = z.object({ rules: z.unknown() });
  const ingressSchema = z.object({ spec: specSchema });

  expect({
    tailnetURL,
    webhookServiceURL,
    record: ctx.stub.inputs.get('cloudflare:index/dnsRecord:DnsRecord::stickybeak-tailnet'),
    rules: ingressSchema.parse(ctx.stub.inputs.get(ingressKey)).spec.rules,
  }).toStrictEqual({
    tailnetURL: 'https://stickybeak.geoff.cloud',
    webhookServiceURL: 'http://stickybeak-webhook.stickybeak.svc.cluster.local:8418',
    record: {
      zoneId: 'zone',
      name: 'stickybeak.geoff.cloud',
      type: 'A',
      content: '100.69.47.33',
      proxied: false,
      ttl: 1,
    },
    rules: [
      {
        host: 'stickybeak.geoff.cloud',
        http: {
          paths: [
            {
              path: '/',
              pathType: 'Prefix',
              backend: { service: { name: 'stickybeak', port: { number: 8417 } } },
            },
          ],
        },
      },
    ],
  });
});

test('it refuses to deploy stickybeak while impd, which imports its machine image, is off', async () => {
  const ctx = await setupTest();

  expect(() => ctx.deploy(undefined)).toThrow(
    'stack config "impd" must be true while stickybeak deploys',
  );

  expect(ctx.stub.registered).not.toContain('kubernetes:core/v1:Namespace::stickybeak');
});
