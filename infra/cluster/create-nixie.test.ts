import { expect, onTestFinished, test } from 'bun:test';
import { ComponentResource, DependencyResource, output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import {
  buildMockNixieInputs,
  importedClaimUID,
} from '../src/test-utils/build-mock-nixie-inputs.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createClusterProvider } from './create-cluster-provider.ts';
import { createNixie } from './create-nixie.ts';

// a held registration stands in for a sandbox image add, a roll or a write that has not finished
async function setupTest() {
  const stub = buildStubResourceMocks(
    [
      'command:local:Command::nixie-sandbox-images',
      'command:local:Command::nixie-update-backup',
      'kubernetes:apps/v1:StatefulSet::nixie',
    ],
    {
      'kubernetes:core/v1:PersistentVolumeClaim::nixie-imported-data': {
        metadata: { name: 'nixie-data', namespace: 'nixie', uid: importedClaimUID },
      },
      'acme:index/certificate:Certificate::nixie': {
        certificatePem: 'leaf-pem',
        issuerPem: 'issuer-pem',
      },
      'kubernetes:core/v1:Secret::nixie-secrets': {
        metadata: { name: 'nixie-secrets-5e6f7a8b', namespace: 'nixie' },
      },
      'kubernetes:core/v1:Secret::nixie-sandbox-images-secrets': {
        metadata: { name: 'nixie-sandbox-images-secrets-1a2b3c4d', namespace: 'nixie' },
      },
    },
  );

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') });

  createNixie(cluster, buildMockNixieInputs(), {
    modelGuest: new DependencyResource('urn:pulumi:test::geoff-cloud::impz:index:Image::guest'),
    zoneID: output('zone'),
    kubeconfig: output('kubeconfig-for-tests'),
    routesNamespaces: ['nixie'],
  });

  return { stub };
}

test('it waits for the image check and gives the Job only its own token Secret', async () => {
  const ctx = await setupTest();

  await ctx.stub.whenRegistered('command:local:Command::nixie-sandbox-images');

  await ctx.stub.whenRegistered(
    'kubernetes:rbac.authorization.k8s.io/v1:RoleBinding::nixie-verify',
  );

  expect(ctx.stub.registered).not.toIncludeAnyMembers([
    'heynixie:k8s:Nixie::nixie',
    'kubernetes:core/v1:ConfigMap::nixie-config',
    'kubernetes:core/v1:Secret::nixie-definitions-key',
    'kubernetes:core/v1:Secret::nixie-secrets',
  ]);

  const command = z
    .object({ environment: z.object({ NIXIE_SANDBOX_IMAGES: z.string() }) })
    .parse(ctx.stub.inputs.get('command:local:Command::nixie-sandbox-images'));

  const payload = z
    .object({ job: z.string() })
    .parse(JSON.parse(command.environment.NIXIE_SANDBOX_IMAGES));

  const volumeSchema = z.object({
    name: z.string(),
    secret: z.object({ secretName: z.string() }).optional(),
  });

  const podSpecSchema = z.object({ volumes: z.array(volumeSchema) });
  const templateSchema = z.object({ spec: podSpecSchema });

  const job = z
    .object({ spec: z.object({ template: templateSchema }) })
    .parse(JSON.parse(payload.job));

  expect(job.spec.template.spec.volumes.find((volume) => volume.name === 'secrets')).toStrictEqual({
    name: 'secrets',
    secret: { secretName: 'nixie-sandbox-images-secrets-1a2b3c4d' },
  });

  expect(ctx.stub.registered).not.toContain(
    'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data',
  );

  ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');
  ctx.stub.releaseKey('command:local:Command::nixie-update-backup');

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  expect(ctx.stub.registered).not.toContain(
    'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data',
  );

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data');
});

test('it changes no nixie resource until the backup before an update ends', async () => {
  const ctx = await setupTest();

  ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');

  await ctx.stub.whenRegistered('command:local:Command::nixie-update-backup');

  await ctx.stub.whenRegistered(
    'kubernetes:rbac.authorization.k8s.io/v1:RoleBinding::nixie-verify',
  );

  // A resource that waits for no backup registers before these later ones, each of which starts only
  // once the one before it has registered.
  for (const name of ['first', 'second', 'third']) {
    const probe = new ComponentResource('test:Probe', name, {});

    await resolveOutput(probe.urn);
  }

  expect(ctx.stub.registered).not.toIncludeAnyMembers([
    'kubernetes:apps/v1:StatefulSet::nixie',
    'kubernetes:core/v1:ConfigMap::nixie-config',
    'kubernetes:core/v1:Secret::nixie-secrets',
    'kubernetes:batch/v1:CronJob::nixie-store-backup',
  ]);

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data');
});

test('it uses the imported claim for the unified service and leaves out the backup job of the kit', async () => {
  const ctx = await setupTest();

  const stub = ctx.stub;

  stub.release();

  await stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-store-backup');
  await stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  expect(stub.registered).not.toIncludeAnyMembers([
    'kubernetes:batch/v1:Job::nixie-install',
    'kubernetes:core/v1:ConfigMap::nixie-backup-script',
    'kubernetes:core/v1:ConfigMap::nixie-backup-config',
    'kubernetes:batch/v1:CronJob::nixie-backup',
    'kubernetes:core/v1:Secret::nixie-backup',
    'kubernetes:core/v1:PersistentVolumeClaim::nixie-data',
    'kubernetes:apps/v1:Deployment::nixie-web',
    'kubernetes:core/v1:Service::nixie-web',
    'kubernetes:core/v1:Secret::nixie-definitions-key',
  ]);

  const target = 'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data';
  const workload = 'kubernetes:apps/v1:StatefulSet::nixie';

  await stub.whenRegistered(target);

  expect(stub.inputs.get(target)).toMatchObject({
    metadata: {
      name: 'nixie-data',
      namespace: 'nixie',
      annotations: { 'kubernetes.io/change-cause': 'nixie.phase=v2' },
    },
  });

  expect(stub.providers.get(target)).toBe(stub.providers.get(workload));

  const template = {
    spec: {
      volumes: expect.arrayContaining([
        { name: 'data', persistentVolumeClaim: { claimName: 'nixie-data' } },
      ]),
    },
  };

  expect(stub.inputs.get(workload)).toMatchObject({ spec: { template } });
  expect(stub.inputs.get(workload)).not.toHaveProperty('spec.volumeClaimTemplates');

  const backend = { service: { name: 'nixie', port: { number: 8080 } } };

  expect(stub.inputs.get('kubernetes:networking.k8s.io/v1:Ingress::nixie')).toMatchObject({
    spec: {
      rules: [
        {
          host: 'chat.example.test',
          http: {
            paths: [
              { path: '/rpc', backend },
              { path: '/', backend },
            ],
          },
        },
      ],
    },
  });

  expect(stub.inputs.get('kubernetes:core/v1:ConfigMap::nixie-config')).toMatchObject({
    data: { 'config.yaml': expect.stringContaining('/run/secrets/impd-token') },
  });
});

test('it backs up the server with its own image, from its own claim, into its own repository', async () => {
  const ctx = await setupTest();

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-store-backup');

  const secret = ctx.stub.inputs.get('kubernetes:core/v1:Secret::nixie-store-backup');

  expect(secret).toMatchObject({
    metadata: { name: 'nixie-store-backup', namespace: 'nixie' },
    stringData: { value: { RESTIC_REPOSITORY: 'storage/nixie-store' } },
  });

  expect(ctx.stub.inputs.get('kubernetes:batch/v1:CronJob::nixie-store-backup')).toMatchObject({
    metadata: { name: 'nixie-store-backup', namespace: 'nixie' },
    spec: {
      schedule: '30 5 * * *',
      timeZone: 'Australia/Melbourne',
      concurrencyPolicy: 'Forbid',
      jobTemplate: {
        spec: {
          template: {
            spec: {
              initContainers: [{ image: `ghcr.io/zgeoff/nixie:0.1.0@sha256:${'1'.repeat(64)}` }],
              containers: [{ envFrom: [{ secretRef: { name: 'nixie-store-backup' } }] }],
              volumes: [
                { name: 'data', persistentVolumeClaim: { claimName: 'nixie-data' } },
                { name: 'tmp', emptyDir: {} },
              ],
            },
          },
        },
      },
    },
  });
});

test('it replaces the StatefulSet by its claim template, and deletes it first', async () => {
  const ctx = await setupTest();

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  const [replace] = ctx.stub.transforms.get('heynixie:k8s:Nixie::nixie') ?? [];
  const args = { custom: true, type: 'kubernetes:apps/v1:StatefulSet', props: {}, opts: {} };

  const workload = await replace?.({ ...args, name: 'nixie' });

  expect(workload?.opts).toMatchObject({
    replaceOnChanges: ['spec.volumeClaimTemplates'],
    deleteBeforeReplace: true,
  });
});

test('it keeps the owner out of the ConfigMap and uses the runtime Secret in the pod', async () => {
  const ctx = await setupTest();

  const stub = ctx.stub;

  stub.release();

  await stub.whenRegistered('kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data');
  await stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  const config = stub.inputs.get('kubernetes:core/v1:ConfigMap::nixie-config');
  const text = JSON.stringify(config);

  expect(text).not.toContain('owner_name');
  expect(text).not.toContain('Fixture');
  expect(text).not.toContain('reader_tokens');
  expect(text).toContain('/run/secrets/captcha-solver-key');

  const workload = stub.inputs.get('kubernetes:apps/v1:StatefulSet::nixie');
  const secrets = stub.inputs.get('kubernetes:core/v1:Secret::nixie-secrets');

  const env = expect.arrayContaining([
    {
      name: 'NIXIE_OWNER_NAME',
      valueFrom: { secretKeyRef: { name: 'nixie-secrets-5e6f7a8b', key: 'owner-name' } },
    },
  ]);

  expect(JSON.stringify(workload)).not.toContain('Fixture');

  expect(workload).toMatchObject({
    spec: { template: { spec: { containers: [{ name: 'nixie', env }] } } },
  });

  expect(secrets).toMatchObject({
    stringData: {
      [runtime.specialSigKey]: runtime.specialSecretSig,
      value: {
        'owner-name': 'Fixture',
        'impd-token': 'fake-token',
        'captcha-solver-key': 'fake-solver',
      },
    },
  });
});
