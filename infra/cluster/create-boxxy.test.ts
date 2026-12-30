import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime, secret } from '@pulumi/pulumi';
import { z } from 'zod';
import type { BoxxyInputs } from '../inputs/index.ts';
import type { BoxxyAlertFeedGrafana } from '../shared/types.ts';
import {
  buildMockNixieInputs,
  importedClaimUID,
} from '../src/test-utils/build-mock-nixie-inputs.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createCluster, createClusterProvider } from './index.ts';

async function setupTest() {
  const stub = buildStubResourceMocks([], {
    'random:index/randomPassword:RandomPassword::boxxy-alert-feed': {
      result: 'generated-boxxy-feed-token',
    },
    'kubernetes:core/v1:PersistentVolumeClaim::nixie-imported-data': {
      metadata: { namespace: 'nixie', name: 'nixie-data', uid: importedClaimUID },
    },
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
  const deploy = (
    publicDoor: BoxxyInputs['config']['publicDoor'],
    alertFeedGrafana?: BoxxyAlertFeedGrafana,
  ) =>
    createCluster(cluster, {
      onePasswordConnect: { credentials: output('{}') },
      nixie: buildMockNixieInputs(),
      nixieModelGuest: cluster,
      boxxy: {
        config: {
          image:
            'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444',
          tailnetHostname: 'boxxy-api.geoff.cloud',
          repos: ['acme/widgets'],
          ...(publicDoor === undefined ? {} : { publicDoor }),
          impCallers: [{ issuer: 'geoffcloud', id: 'imp-0001', caller: 'lead-agent' }],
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
      ...(alertFeedGrafana === undefined ? {} : { alertFeedGrafana }),
      impdTrustDocument: output('{"issuer":"geoffcloud","keys":[],"retire":[]}'),
      boxxyImpd: { token: output('imp_quarry-test-value') },
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
    });

  // the mock keeps a secret value under `value`, beside Pulumi's secret signature
  const secretValues = z.record(z.string(), z.string());
  const envSecretSchema = z.object({ stringData: z.object({ value: secretValues }) });
  const portSchema = z.object({ containerPort: z.number(), name: z.string() });
  const containerSchema = z.object({ name: z.string(), ports: z.array(portSchema) });
  const podSpecSchema = z.object({ containers: z.array(containerSchema) });
  const templateSchema = z.object({ spec: podSpecSchema });
  const podSchema = z.object({ template: templateSchema });

  const readDoorVariables = () => {
    const envSecret = envSecretSchema.parse(
      stub.inputs.get('kubernetes:core/v1:Secret::boxxy-env'),
    );

    const entries = Object.entries(envSecret.stringData.value);

    return Object.fromEntries(entries.filter(([name]) => name.startsWith('BOXXY_DOOR_')));
  };

  const readContainerPorts = () => {
    const spec = stub.inputs.get('kubernetes:apps/v1:StatefulSet::boxxy')?.['spec'];

    return podSchema.parse(spec).template.spec.containers;
  };

  const envVarSchema = z.object({ name: z.string(), value: z.unknown() });
  const envContainerSchema = z.object({ env: z.array(envVarSchema) });
  const envPodSpecSchema = z.object({ containers: z.array(envContainerSchema) });
  const envPodSchema = z.object({ template: z.object({ spec: envPodSpecSchema }) });

  const readImpDoorVariables = () => {
    const spec = stub.inputs.get('kubernetes:apps/v1:StatefulSet::boxxy')?.['spec'];
    const env = envPodSchema.parse(spec).template.spec.containers.flatMap((item) => item.env);

    return Object.fromEntries(
      env
        .filter((entry) => entry.name.startsWith('BOXXY_IMP_'))
        .map((entry) => [entry.name, entry.value]),
    );
  };

  const readPolicy = () =>
    stub.inputs.get('kubernetes:networking.k8s.io/v1:NetworkPolicy::boxxy-server')?.['spec'];

  const readSecretVariables = (prefix: string) => {
    const envSecret = envSecretSchema.parse(
      stub.inputs.get('kubernetes:core/v1:Secret::boxxy-env'),
    );

    const entries = Object.entries(envSecret.stringData.value);

    return Object.fromEntries(entries.filter(([name]) => name.startsWith(prefix)));
  };

  return {
    stub,
    deploy,
    readSecretVariables,
    readDoorVariables,
    readContainerPorts,
    readImpDoorVariables,
    readPolicy,
  };
}

test("it serves the server to the imp relay on its pinned ClusterIP, and hands the pod impd's trust document and the imp list", async () => {
  const ctx = await setupTest();

  ctx.deploy(undefined);

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::boxxy');

  expect({
    service: ctx.stub.inputs.get('kubernetes:core/v1:Service::boxxy-imp'),
    variables: ctx.readImpDoorVariables(),
  }).toStrictEqual({
    service: {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: {
        name: 'boxxy-imp',
        namespace: 'boxxy',
        annotations: { 'pulumi.com/skipAwait': 'true' },
      },
      spec: {
        type: 'ClusterIP',
        clusterIP: '10.43.0.80',
        selector: { app: 'boxxy-server' },
        ports: [{ name: 'rpc', port: 8090, targetPort: 'rpc' }],
      },
    },
    variables: {
      BOXXY_IMP_AUDIENCE: 'boxxy.imp.internal',
      BOXXY_IMP_ISSUERS: '[{"issuer":"geoffcloud","keys":[],"retire":[]}]',
      BOXXY_IMP_CALLERS: '[{"issuer":"geoffcloud","id":"imp-0001","caller":"lead-agent"}]',
    },
  });
});

test('it wires the door into the Service, the Secret, the policy, the pod and the route when publicDoor is set', async () => {
  const ctx = await setupTest();

  const workloads = ctx.deploy({ hostname: 'boxxy.geoff.cloud' });

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::boxxy');

  const route = workloads.boxxyDoorRoute;

  // the RPC port, which nixie's Traefik and the tailnet reach
  const rpcIngress = {
    from: [
      {
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'nixie-ingress' } },
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
      },
      { ipBlock: { cidr: '100.64.0.0/10' } },
    ],
    ports: [{ port: 8090, protocol: 'TCP' }],
  };

  // the door's port, which only the shared tunnel's cloudflared reaches
  const doorIngress = {
    from: [
      {
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'ingress' } },
        podSelector: { matchLabels: { app: 'cloudflared' } },
      },
    ],
    ports: [{ port: 8092, protocol: 'TCP' }],
  };

  expect(ctx.stub.inputs.get('kubernetes:core/v1:Service::boxxy-door')?.['spec']).toStrictEqual({
    type: 'ClusterIP',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'door', port: 8092, targetPort: 'door' }],
  });

  expect({
    policy: ctx.readPolicy(),
    variables: ctx.readDoorVariables(),
    containers: ctx.readContainerPorts(),
  }).toStrictEqual({
    policy: {
      ingress: [rpcIngress, doorIngress],
      podSelector: { matchLabels: { app: 'boxxy-server' } },
      policyTypes: ['Ingress'],
    },
    variables: { BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.geoff.cloud', BOXXY_DOOR_PORT: '8092' },
    containers: [
      {
        name: 'boxxy',
        ports: [
          { containerPort: 8090, name: 'rpc' },
          { containerPort: 8092, name: 'door' },
        ],
      },
    ],
  });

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

  // the RPC port, which nixie's Traefik and the tailnet reach
  const rpcIngress = {
    from: [
      {
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'nixie-ingress' } },
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
      },
      { ipBlock: { cidr: '100.64.0.0/10' } },
    ],
    ports: [{ port: 8090, protocol: 'TCP' }],
  };

  expect(workloads.boxxyDoorRoute).toBeUndefined();

  expect({
    doorService: ctx.stub.registered.includes('kubernetes:core/v1:Service::boxxy-door'),
    policy: ctx.readPolicy(),
    variables: ctx.readDoorVariables(),
    containers: ctx.readContainerPorts(),
  }).toStrictEqual({
    doorService: false,
    policy: {
      ingress: [rpcIngress],
      podSelector: { matchLabels: { app: 'boxxy-server' } },
      policyTypes: ['Ingress'],
    },
    variables: {},
    containers: [{ name: 'boxxy', ports: [{ containerPort: 8090, name: 'rpc' }] }],
  });
});

test("it gives the pod impd's address and boxxy's token, and opens its egress to impd's API alone", async () => {
  const ctx = await setupTest();

  ctx.deploy(undefined);

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::boxxy');

  expect({
    variables: ctx.readSecretVariables('BOXXY_IMPD_'),
    egress: ctx.stub.inputs.get('kubernetes:networking.k8s.io/v1:NetworkPolicy::boxxy-egress')?.[
      'spec'
    ],
  }).toStrictEqual({
    variables: {
      BOXXY_IMPD_URL: 'https://dash.impz.geoff.cloud',
      BOXXY_IMPD_TOKEN: 'imp_quarry-test-value',
    },
    egress: {
      podSelector: { matchLabels: { app: 'boxxy-server' } },
      policyTypes: ['Egress'],
      egress: [
        { to: [{ ipBlock: { cidr: '100.75.9.119/32' } }], ports: [{ protocol: 'TCP', port: 443 }] },
      ],
    },
  });
});

test('it passes the Grafana Viewer token and a generated boxxy caller token to the pod', async () => {
  const ctx = await setupTest();

  ctx.deploy(undefined, {
    url: 'http://grafana.example.test',
    token: secret('grafana-viewer-token'),
  });

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::boxxy');

  expect({
    variables: ctx.readSecretVariables('BOXXY_ALERT_FEED_'),
    password: ctx.stub.inputs.get('random:index/randomPassword:RandomPassword::boxxy-alert-feed'),
  }).toStrictEqual({
    variables: {
      BOXXY_ALERT_FEED_GRAFANA_URL: 'http://grafana.example.test',
      BOXXY_ALERT_FEED_GRAFANA_TOKEN: 'grafana-viewer-token',
      BOXXY_ALERT_FEED_TOKEN: 'generated-boxxy-feed-token',
    },
    password: { length: 32, special: false },
  });
});
