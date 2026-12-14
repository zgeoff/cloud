import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import type { BoxxyInputs } from '../inputs/index.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createCluster, createClusterProvider } from './index.ts';

async function setupTest() {
  const stub = buildStubResourceMocks([], {
    'acme:index/certificate:Certificate::nixie': {
      certificatePem: 'leaf-pem',
      issuerPem: 'issuer-pem',
    },
    'acme:index/certificate:Certificate::boxxy-tailnet': {
      certificatePem: 'leaf-pem',
      issuerPem: 'issuer-pem',
    },
    'kubernetes:core/v1:Secret::nixie-secrets': {
      metadata: { name: 'nixie-secrets-5e6f7a8b', namespace: 'nixie' },
    },
    'kubernetes:core/v1:Secret::nixie-sandbox-images-secrets': {
      metadata: { name: 'nixie-sandbox-images-secrets-1a2b3c4d', namespace: 'nixie' },
    },
  });

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') });

  // boxxy's tailnet route goes through nixie's Traefik, so the cluster needs nixie beside it
  const deploy = (publicDoor: BoxxyInputs['config']['publicDoor']) =>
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
      boxxy: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          tailnetHostname: 'boxxy-api.geoff.cloud',
          repos: ['acme/widgets'],
          ...(publicDoor === undefined ? {} : { publicDoor }),
        },
        pullCredential: {
          username: 'octo-puller',
          token: output('ghp_fake0token0for0tests0only0000000000'),
        },
        secrets: {
          callerTokens: {
            owner: output('owner-token'),
            leadAgent: output('lead-agent-token'),
            deploy: output('deploy-token'),
          },
          claudeToken: output('claude-token'),
          githubApp: { appID: output('424242'), privateKey: output('app-key') },
          pathsToken: output('paths-token'),
          atcToken: output('atc-token'),
          pepysToken: output('quay-ingest-token'),
          noslopApp: {
            appID: output('737373'),
            privateKey: output('noslop-key'),
            installationID: output('818181'),
          },
        },
      },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    });

  return { stub, deploy };
}

test('it wires the door into the Service, the Secret, the policy, the pod and the route when publicDoor is set', async () => {
  const ctx = await setupTest();

  const workloads = ctx.deploy({ hostname: 'boxxy.geoff.cloud' });

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::boxxy');

  const route = workloads.boxxyDoorRoute;

  expect(ctx.stub.inputs.get('kubernetes:core/v1:Service::boxxy-door')?.['spec']).toStrictEqual({
    type: 'ClusterIP',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'door', port: 8092, targetPort: 'door' }],
  });

  expect(
    JSON.stringify(
      ctx.stub.inputs.get('kubernetes:networking.k8s.io/v1:NetworkPolicy::boxxy-server'),
    ),
  ).toContain('"port":8092');

  // the Secret's data is secret-wrapped, so read it as text
  const env = JSON.stringify(ctx.stub.inputs.get('kubernetes:core/v1:Secret::boxxy-env'));

  expect(env).toContain('"BOXXY_DOOR_PUBLIC_URL":"https://boxxy.geoff.cloud"');
  expect(env).toContain('"BOXXY_DOOR_PORT":"8092"');

  expect(
    JSON.stringify(ctx.stub.inputs.get('kubernetes:apps/v1:StatefulSet::boxxy')?.['spec']),
  ).toContain('"containerPort":8092,"name":"door"');

  expect({
    hostname: route?.hostname,
    service: route === undefined ? undefined : await resolveOutput(route.service),
  }).toStrictEqual({
    hostname: 'boxxy.geoff.cloud',
    service: 'http://boxxy-door.boxxy.svc.cluster.local:8092',
  });
});

test('it creates no door Service, route or variable when publicDoor is unset', async () => {
  const ctx = await setupTest();

  const workloads = ctx.deploy(undefined);

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::boxxy');

  expect(workloads.boxxyDoorRoute).toBeUndefined();
  expect(ctx.stub.registered).not.toContain('kubernetes:core/v1:Service::boxxy-door');

  expect(JSON.stringify(ctx.stub.inputs.get('kubernetes:core/v1:Secret::boxxy-env'))).not.toContain(
    'BOXXY_DOOR',
  );

  expect(
    JSON.stringify(ctx.stub.inputs.get('kubernetes:apps/v1:StatefulSet::boxxy')?.['spec']),
  ).not.toContain('"door"');
});
