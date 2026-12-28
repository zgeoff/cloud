import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import { buildMockATCGatewayConfig } from '../src/test-utils/build-mock-atc-gateway-config.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createCluster, createClusterProvider } from './index.ts';

test("it returns the files service's route, from its configured host to its Service, when files is set", async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const workloads = createCluster(
    createClusterProvider('k3s', {
      kubeconfig: output('kubeconfig-for-tests'),
    }),
    {
      onePasswordConnect: { credentials: output('{}') },
      files: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-files:0123456@sha256:3333333333333333333333333333333333333333333333333333333333333333',
          hostname: 'files.geoff.cloud',
        },
        pullCredential: {
          username: 'octo-puller',
          token: output('ghp_fake0token0for0tests0only0000000000'),
        },
        tokenHashes: {
          agent: output('a'.repeat(64)),
          owner: output('b'.repeat(64)),
        },
      },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    },
  );

  if (workloads.filesRoute === undefined) {
    throw new Error('the cluster returned no files route');
  }

  const service = await resolveOutput(workloads.filesRoute.service);

  expect(workloads.filesRoute.hostname).toBe('files.geoff.cloud');
  expect(service).toBe('http://files.files.svc.cluster.local:8080');
});

test('it returns no files route while files is unset', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const workloads = createCluster(
    createClusterProvider('k3s', {
      kubeconfig: output('kubeconfig-for-tests'),
    }),
    {
      onePasswordConnect: { credentials: output('{}') },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    },
  );

  expect(workloads.filesRoute).toBeUndefined();
});

test("it writes the gateway's service token Secret, with the public URL's /mcp as its resource, and passes the file to the gateway, while a service token is set", async () => {
  const token = `atcs_${'c'.repeat(40)}`;
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
    onePasswordConnect: { credentials: output('{}') },
    atcGateway: {
      inputs: {
        config: buildMockATCGatewayConfig({ publicURL: 'https://atc.geoff.cloud' }),
        secrets: {
          pullCredential: {
            username: 'octo-puller',
            token: output('ghp_fake0token0for0tests0only0000000000'),
          },
          tokens: { geoffcloud: output('daemon-token-for-tests') },
          ownerEmail: output('owner@fixture.invalid'),
          serviceTokens: { nixie: output(token) },
        },
      },
      tunnelToken: output('tunnel-token-for-tests'),
    },
    zoneID: output('zone'),
    kubeconfig: output('kubeconfig-for-tests'),
  });

  await stub.whenRegistered('kubernetes:apps/v1:Deployment::atc-gateway');
  await stub.whenRegistered('kubernetes:core/v1:Secret::atc-gateway-service-tokens');

  // the mock keeps a secret value under `value`, beside Pulumi's secret signature
  const tokenFile = z.object({ 'service-tokens.json': z.string() });

  const tokenSecret = z
    .object({
      metadata: z.object({ name: z.string().optional() }),
      stringData: z.object({ value: tokenFile }),
    })
    .parse(stub.inputs.get('kubernetes:core/v1:Secret::atc-gateway-service-tokens'));

  const registered = stub.inputs.get('kubernetes:apps/v1:Deployment::atc-gateway');
  const deployment = JSON.stringify(registered);

  expect(tokenSecret.metadata.name).toBeUndefined();

  expect(JSON.parse(tokenSecret.stringData.value['service-tokens.json'])).toStrictEqual({
    resource: 'https://atc.geoff.cloud/mcp',
    clients: { nixie: { scopes: ['read', 'spawn', 'message', 'kill'], tokens: [token] } },
  });

  expect(deployment).toContain('--service-token-file');
});

test('it writes the service token Secret with each read client of a secret digest, and passes the flag, while no service token is set', async () => {
  const stub = buildStubResourceMocks();
  const digest = '3'.repeat(64);

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
    onePasswordConnect: { credentials: output('{}') },
    atcGateway: {
      inputs: {
        config: buildMockATCGatewayConfig({
          publicURL: 'https://atc.geoff.cloud',
          serviceClientDigests: { 'reader-one': digest },
        }),
        secrets: {
          pullCredential: {
            username: 'octo-puller',
            token: output('ghp_fake0token0for0tests0only0000000000'),
          },
          tokens: { geoffcloud: output('daemon-token-for-tests') },
          ownerEmail: output('owner@fixture.invalid'),
        },
      },
      tunnelToken: output('tunnel-token-for-tests'),
    },
    zoneID: output('zone'),
    kubeconfig: output('kubeconfig-for-tests'),
  });

  await stub.whenRegistered('kubernetes:apps/v1:Deployment::atc-gateway');
  await stub.whenRegistered('kubernetes:core/v1:Secret::atc-gateway-service-tokens');

  // the mock keeps a secret value under `value`, beside Pulumi's secret signature
  const tokenFile = z.object({ 'service-tokens.json': z.string() });

  const tokenSecret = z
    .object({ stringData: z.object({ value: tokenFile }) })
    .parse(stub.inputs.get('kubernetes:core/v1:Secret::atc-gateway-service-tokens'));

  const deployment = JSON.stringify(stub.inputs.get('kubernetes:apps/v1:Deployment::atc-gateway'));

  expect(JSON.parse(tokenSecret.stringData.value['service-tokens.json'])).toStrictEqual({
    resource: 'https://atc.geoff.cloud/mcp',
    clients: { 'reader-one': { scopes: ['read'], secretDigests: [digest] } },
  });

  expect(deployment).toContain('--service-token-file');
});

test('it writes no service token Secret and passes no flag to the gateway while no service token is set', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
    onePasswordConnect: { credentials: output('{}') },
    atcGateway: {
      inputs: {
        config: buildMockATCGatewayConfig({ publicURL: 'https://atc.geoff.cloud' }),
        secrets: {
          pullCredential: {
            username: 'octo-puller',
            token: output('ghp_fake0token0for0tests0only0000000000'),
          },
          tokens: { geoffcloud: output('daemon-token-for-tests') },
          ownerEmail: output('owner@fixture.invalid'),
        },
      },
      tunnelToken: output('tunnel-token-for-tests'),
    },
    zoneID: output('zone'),
    kubeconfig: output('kubeconfig-for-tests'),
  });

  await stub.whenRegistered('kubernetes:apps/v1:Deployment::atc-gateway');

  const registered = stub.inputs.get('kubernetes:apps/v1:Deployment::atc-gateway');
  const deployment = JSON.stringify(registered);

  expect(stub.registered).not.toContain('kubernetes:core/v1:Secret::atc-gateway-service-tokens');
  expect(deployment).not.toContain('service-token');
});

test('it creates no boxxy server while boxxy is unset', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const workloads = createCluster(
    createClusterProvider('k3s', {
      kubeconfig: output('kubeconfig-for-tests'),
    }),
    {
      onePasswordConnect: { credentials: output('{}') },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    },
  );

  await stub.whenRegistered('kubernetes:core/v1:Namespace::onepassword');

  expect(workloads.boxxyTailnetURL).toBeUndefined();
  expect(stub.registered.filter((key) => key.includes('boxxy'))).toBeEmpty();
});

test('it creates the egress deny in each namespace k3s creates, kube-system and default included', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  createCluster(
    createClusterProvider('k3s', {
      kubeconfig: output('kubeconfig-for-tests'),
    }),
    {
      onePasswordConnect: { credentials: output('{}') },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    },
  );

  await Promise.all(
    ['default', 'kube-node-lease', 'kube-public', 'kube-system'].map((namespace) =>
      stub.whenRegistered(
        `kubernetes:networking.k8s.io/v1:NetworkPolicy::${namespace}-egress-deny`,
      ),
    ),
  );

  expect(
    stub.inputs.get('kubernetes:networking.k8s.io/v1:NetworkPolicy::kube-system-egress-deny'),
  ).toStrictEqual({
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: 'egress-deny', namespace: 'kube-system' },
    spec: {
      podSelector: {},
      policyTypes: ['Egress'],
      egress: [
        {
          to: [
            {
              ipBlock: {
                cidr: '0.0.0.0/0',
                except: ['100.64.0.0/10', '10.88.0.0/16'],
              },
            },
          ],
        },
      ],
    },
  });
});

test('it creates the egress deny in a namespace it creates itself', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  createCluster(
    createClusterProvider('k3s', {
      kubeconfig: output('kubeconfig-for-tests'),
    }),
    {
      onePasswordConnect: { credentials: output('{}') },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    },
  );

  await stub.whenRegistered(
    'kubernetes:networking.k8s.io/v1:NetworkPolicy::onepassword-egress-deny',
  );

  expect(
    stub.inputs.get('kubernetes:networking.k8s.io/v1:NetworkPolicy::onepassword-egress-deny'),
  ).toStrictEqual({
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: 'egress-deny', namespace: 'onepassword' },
    spec: {
      podSelector: {},
      policyTypes: ['Egress'],
      egress: [
        {
          to: [
            {
              ipBlock: {
                cidr: '0.0.0.0/0',
                except: ['100.64.0.0/10', '10.88.0.0/16'],
              },
            },
          ],
        },
      ],
    },
  });
});

test("it refuses pepys's tailnet hostname without nixie, whose Traefik carries the route", async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  expect(() =>
    createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
      onePasswordConnect: { credentials: output('{}') },
      pepys: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-pepys:0.4.0-3f9c1d2a7b10@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          webhookHostname: 'pepys-webhook.geoff.cloud',
          tailnetHostname: 'pepys-api.geoff.cloud',
        },
        pullCredential: {
          username: 'octo-puller',
          token: output('ghp_fake0token0for0tests0only0000000000'),
        },
        secrets: {
          garageRPCSecret: output('rpc-secret-for-tests'),
          garageAdminToken: output('admin-token-for-tests'),
          s2GarageAccessKeyID: output('GK0123456789abcdef01234567'),
          s2GarageSecretAccessKey: output('s2-garage-secret-for-tests'),
          s2AccessToken: output('s2-token-for-tests'),
          ingest: {},
        },
      },
      impdTrustDocument: output('{"keys":[]}'),
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    }),
  ).toThrowWithMessage(
    Error,
    'stack config "pepys.tailnetHostname" needs stack config "nixie": the route goes through nixie\'s Traefik',
  );
});

test("it refuses boxxy's tailnet hostname without nixie, whose Traefik carries the route", async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  expect(() =>
    createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
      onePasswordConnect: { credentials: output('{}') },
      boxxy: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          tailnetHostname: 'boxxy-api.geoff.cloud',
          repos: ['acme/widgets'],
          impCallers: [],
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
          readApp: {
            clientID: output('Iv23liOrchardApp'),
            installationID: output('81234567'),
            privateKey: output('read-app-key'),
          },
          atcToken: output('atc-token'),
          pepysToken: output('quay-ingest-token'),
          noslopApp: {
            appID: output('737373'),
            privateKey: output('noslop-key'),
            installationID: output('818181'),
          },
        },
      },
      impdTrustDocument: output('{"keys":[]}'),
      boxxyImpd: { token: output('imp_quarry-test-value') },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    }),
  ).toThrowWithMessage(
    Error,
    'stack config "boxxy.tailnetHostname" needs stack config "nixie": the route goes through nixie\'s Traefik',
  );
});

test('it refuses boxxy while impd is off, before any other boxxy check', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  expect(() =>
    createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
      onePasswordConnect: { credentials: output('{}') },
      boxxy: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          tailnetHostname: 'boxxy-api.geoff.cloud',
          repos: ['acme/widgets'],
          impCallers: [],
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
          readApp: {
            clientID: output('Iv23liOrchardApp'),
            installationID: output('81234567'),
            privateKey: output('read-app-key'),
          },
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
    }),
  ).toThrow('stack config "impd" must be true while boxxy deploys');
});

test("it refuses the forwarders' route without nixie, whose Traefik carries the route", async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  expect(() =>
    createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
      onePasswordConnect: { credentials: output('{}') },
      pepys: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-pepys:0.4.0-3f9c1d2a7b10@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          webhookHostname: 'pepys-webhook.geoff.cloud',
          forwarder: {
            hostname: 'pepys-forwarder.geoff.cloud',
            audience: 'pepys-forwarders-for-tests',
          },
        },
        pullCredential: {
          username: 'octo-puller',
          token: output('ghp_fake0token0for0tests0only0000000000'),
        },
        secrets: {
          garageRPCSecret: output('rpc-secret-for-tests'),
          garageAdminToken: output('admin-token-for-tests'),
          s2GarageAccessKeyID: output('GK0123456789abcdef01234567'),
          s2GarageSecretAccessKey: output('s2-garage-secret-for-tests'),
          s2AccessToken: output('s2-token-for-tests'),
          ingest: {},
        },
      },
      impdTrustDocument: output('{"keys":[]}'),
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    }),
  ).toThrowWithMessage(
    Error,
    'stack config "pepys.forwarder" needs stack config "nixie": the route goes through nixie\'s Traefik',
  );
});

test('it refuses pepys while impd is off, before any other pepys check', async () => {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  expect(() =>
    createCluster(createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }), {
      onePasswordConnect: { credentials: output('{}') },
      pepys: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-pepys:0.3.1-3f9c1d2a7b10@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          webhookHostname: 'pepys-webhook.geoff.cloud',
          apiHostname: 'pepys.geoff.cloud',
          tailnetHostname: 'pepys.tailnet.invalid',
        },
        pullCredential: {
          username: 'octo-puller',
          token: output('ghp_fake0token0for0tests0only0000000000'),
        },
        secrets: {
          garageRPCSecret: output('garage-rpc-secret-for-tests'),
          garageAdminToken: output('garage-admin-token-for-tests'),
          s2GarageAccessKeyID: output('GK0123456789abcdef01234567'),
          s2GarageSecretAccessKey: output('s2-garage-secret-for-tests'),
          s2AccessToken: output('s2-access-token-for-tests'),
          ingest: {},
        },
      },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    }),
  ).toThrow('stack config "impd" must be true while pepys deploys');
});
