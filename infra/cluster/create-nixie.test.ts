import { expect, onTestFinished, test } from 'bun:test';
import {
  DependencyProviderResource,
  DependencyResource,
  Output,
  Resource,
  isSecret,
  output,
  runtime,
} from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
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
    ['command:local:Command::nixie-sandbox-images', 'kubernetes:apps/v1:StatefulSet::nixie'],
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

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  expect(ctx.stub.registered).not.toContain(
    'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data',
  );

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data');
});

test('it uses the imported claim for both the unified service and its daily backup', async () => {
  const ctx = await setupTest();

  const stub = ctx.stub;

  stub.release();

  await stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-backup');
  await stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  expect(stub.registered).not.toIncludeAnyMembers([
    'kubernetes:batch/v1:Job::nixie-install',
    'kubernetes:core/v1:ConfigMap::nixie-backup-script',
    'kubernetes:core/v1:ConfigMap::nixie-backup-config',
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

  expect(stub.inputs.get('kubernetes:batch/v1:CronJob::nixie-backup')).toMatchObject({
    spec: {
      schedule: '0 4 * * *',
      timeZone: 'Australia/Melbourne',
      jobTemplate: { spec: { template } },
    },
  });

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

test('it scopes the pull wait and fixed-name replacements to the intended resources', async () => {
  const ctx = await setupTest();

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-backup');
  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  const [transform, replace] = ctx.stub.transforms.get('heynixie:k8s:Nixie::nixie') ?? [];

  const kitWait = new DependencyResource(
    'urn:pulumi:test::geoff-cloud::command:local:Command::nixie-sandbox-images',
  );

  const provider = new DependencyProviderResource(
    'urn:pulumi:test::geoff-cloud::pulumi:providers:kubernetes::k3s::k3s-id',
  );

  const props = ctx.stub.inputs.get('kubernetes:batch/v1:CronJob::nixie-backup');

  invariant(props !== undefined);

  const original = structuredClone(props);

  const cronJob = await transform?.({
    custom: true,
    type: 'kubernetes:batch/v1:CronJob',
    name: 'nixie-backup',
    props,
    opts: { provider, dependsOn: [kitWait] },
  });

  const statefulSet = await transform?.({
    custom: true,
    type: 'kubernetes:apps/v1:StatefulSet',
    name: 'nixie',
    props: { metadata: { name: 'nixie' } },
    opts: { provider, dependsOn: [kitWait] },
  });

  const waits = z.array(z.instanceof(Resource)).parse(cronJob?.opts.dependsOn);

  const urns = await Promise.all(waits.map((wait) => resolveOutput(wait.urn)));

  const workload = await replace?.({
    custom: true,
    type: 'kubernetes:apps/v1:StatefulSet',
    name: 'nixie',
    props: {},
    opts: { provider, dependsOn: [kitWait] },
  });

  expect(workload?.opts).toMatchObject({
    replaceOnChanges: ['spec.volumeClaimTemplates'],
    deleteBeforeReplace: true,
  });

  const backup = await replace?.({
    custom: true,
    type: 'kubernetes:core/v1:Secret',
    name: 'nixie-backup',
    props: {},
    opts: { provider },
  });

  expect(backup?.opts).toMatchObject({ deleteBeforeReplace: true });
  expect(props).toStrictEqual(original);

  const limits = z.looseObject({ memory: z.string() });
  const resources = z.looseObject({ limits });
  const container = z.looseObject({ name: z.literal('backup'), resources });
  const pod = z.looseObject({ containers: z.tuple([container]) });
  const template = z.looseObject({ spec: pod });
  const job = z.looseObject({ template });
  const jobTemplate = z.looseObject({ spec: job });
  const spec = z.looseObject({ jobTemplate });
  const expected = z.looseObject({ spec }).parse(original);
  const [backupContainer] = expected.spec.jobTemplate.spec.template.spec.containers;

  expect(backupContainer.resources.limits.memory).toBe('512Mi');

  backupContainer.resources.limits.memory = '2Gi';

  expect(cronJob?.props).toStrictEqual(expected);
  expect(cronJob?.opts.provider).toBe(provider);

  expect(urns).toStrictEqual([
    'urn:pulumi:test::geoff-cloud::command:local:Command::nixie-sandbox-images',
    'urn:pulumi:test::geoff-cloud::kubernetes:core/v1:Secret::nixie-ghcr-pull',
  ]);

  expect(statefulSet?.props).toStrictEqual({ metadata: { name: 'nixie' } });
  expect(statefulSet?.opts.provider).toBe(provider);
  expect(statefulSet?.opts.dependsOn).toStrictEqual([kitWait]);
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

test('it changes only backup memory on a secret CronJob spec and keeps its dependencies', async () => {
  const ctx = await setupTest();

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-backup');

  const [transform] = ctx.stub.transforms.get('heynixie:k8s:Nixie::nixie') ?? [];
  const urn = 'urn:pulumi:test::cloud::kubernetes:core/v1:Secret::backup';
  const sidecar = { name: 'other', resources: { limits: { memory: '512Mi' } } };

  const buildSpec = (memory: string) => ({
    schedule: '0 4 * * *',
    jobTemplate: {
      spec: {
        template: {
          spec: {
            initContainers: [sidecar],
            containers: [
              sidecar,
              {
                name: 'backup',
                resources: { requests: { memory: '128Mi' }, limits: { cpu: '1', memory } },
              },
            ],
          },
        },
      },
    },
  });

  const spec: unknown = runtime.deserializeProperty({
    [runtime.specialSigKey]: runtime.specialOutputValueSig,
    value: buildSpec('512Mi'),
    secret: true,
    dependencies: [urn],
  });

  const args = {
    custom: true,
    type: 'kubernetes:batch/v1:CronJob',
    name: 'nixie-backup',
    props: { spec },
    opts: {},
  };

  const result = await transform?.(args);

  const changed: unknown = result?.props['spec'];

  invariant(Output.isInstance(changed));

  const dependencies = new Set<Resource>();

  await runtime.serializeProperty('spec', changed, dependencies);

  const urns = await Promise.all([...dependencies].map((resource) => resolveOutput(resource.urn)));
  const other = await transform?.({ ...args, name: 'other' });

  expect(other?.props['spec']).toBe(spec);
  expect(urns).toStrictEqual([urn]);

  await expect(isSecret(changed)).resolves.toBeTrue();
  await expect(resolveOutput(changed)).resolves.toStrictEqual(buildSpec('2Gi'));
});
