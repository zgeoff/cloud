import { expect, onTestFinished, test } from 'bun:test';
import {
  DependencyProviderResource,
  DependencyResource,
  Resource,
  output,
  runtime,
} from '@pulumi/pulumi';
import { z } from 'zod';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createClusterProvider } from './create-cluster-provider.ts';
import { createNixie } from './create-nixie.ts';

// a held registration stands in for a sandbox image add, a roll or a write that has not finished
async function setupTest(alsoHeld: readonly string[] = []) {
  const stub = buildStubResourceMocks(
    [
      'command:local:Command::nixie-sandbox-images',
      'kubernetes:apps/v1:StatefulSet::nixie',
      ...alsoHeld,
    ],
    {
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

  return {
    stub,
    cluster: createClusterProvider('k3s', { kubeconfig: output('kubeconfig-for-tests') }),
  };
}

test("it registers none of nixie's component, config, definitions key and Secret while the sandbox image Command has not finished", async () => {
  const ctx = await setupTest();

  createNixie(
    ctx.cluster,
    {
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
    {
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
      routesNamespaces: ['nixie'],
    },
    () => 'fixture: true',
  );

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
});

test("it mounts the sandbox image Job's own copy of nixie's Secret in the Job", async () => {
  const ctx = await setupTest();

  createNixie(
    ctx.cluster,
    {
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
    {
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
      routesNamespaces: ['nixie'],
    },
    () => 'fixture: true',
  );

  await ctx.stub.whenRegistered('command:local:Command::nixie-sandbox-images');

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
});

test("it registers no copy of the config for the backup's restore while nixie's StatefulSet has not rolled", async () => {
  const ctx = await setupTest();

  createNixie(
    ctx.cluster,
    {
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
      backup: {
        image:
          'ghcr.io/zgeoff/nixie-backup:0.43.0@sha256:2222222222222222222222222222222222222222222222222222222222222222',
        pullCredential: { username: 'octo-puller', token: output('fake-pull-token') },
        secrets: {
          dataRepository: output('s3:https://r2.example.test/data'),
          dataPassword: output('fake-data-password'),
          keyRepository: output('s3:https://r2.example.test/keys'),
          keyPassword: output('fake-key-password'),
          accessKeyID: output('fake-access-key-id'),
          secretAccessKey: output('fake-secret-access-key'),
        },
      },
    },
    {
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
      routesNamespaces: ['nixie'],
    },
    () => 'fixture: true',
  );

  ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  expect(ctx.stub.registered).not.toContain('kubernetes:core/v1:ConfigMap::nixie-backup-config');
});

test.each([undefined, 'offline', 'stopped'] as const)(
  'it retains the kit resources, provider, volume and schedule with phase %s',
  async (phase) => {
    const ctx = await setupTest();

    const ingress = createNixie(
      ctx.cluster,
      {
        config: {
          ...(phase === undefined ? {} : { phase }),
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
        backup: {
          image:
            'ghcr.io/zgeoff/nixie-backup:0.43.0@sha256:2222222222222222222222222222222222222222222222222222222222222222',
          pullCredential: { username: 'octo-puller', token: output('fake-pull-token') },
          secrets: {
            dataRepository: output('s3:https://r2.example.test/data'),
            dataPassword: output('fake-data-password'),
            keyRepository: output('s3:https://r2.example.test/keys'),
            keyPassword: output('fake-key-password'),
            accessKeyID: output('fake-access-key-id'),
            secretAccessKey: output('fake-secret-access-key'),
          },
        },
      },
      {
        zoneID: output('zone'),
        kubeconfig: output('kubeconfig-for-tests'),
        routesNamespaces: ['nixie'],
      },
      () => 'fixture: true',
    );

    const target = 'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data';

    ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');

    await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
    await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

    // The switch reads this marker on rollback too. Wait for v1 before publishing either phase.
    expect(ctx.stub.registered).not.toContain(target);

    ctx.stub.release();

    await ctx.stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-backup');
    await ctx.stub.whenRegistered('kubernetes:apps/v1:Deployment::nixie-web');

    const claimSchema = z.object({ spec: z.object({ storageClassName: z.string() }) });

    const statefulSet = z
      .object({ spec: z.object({ volumeClaimTemplates: z.array(claimSchema) }) })
      .parse(ctx.stub.inputs.get('kubernetes:apps/v1:StatefulSet::nixie'));

    const cronJob = z
      .object({ spec: z.object({ schedule: z.string(), timeZone: z.string() }) })
      .parse(ctx.stub.inputs.get('kubernetes:batch/v1:CronJob::nixie-backup'));

    const moved = [
      'kubernetes:core/v1:Service::nixie',
      'kubernetes:apps/v1:StatefulSet::nixie',
      'kubernetes:core/v1:ConfigMap::nixie-config',
      'kubernetes:core/v1:Secret::nixie-secrets',
      'kubernetes:core/v1:Secret::nixie-definitions-key',
      'kubernetes:core/v1:Service::nixie-web',
      'kubernetes:apps/v1:Deployment::nixie-web',
      'kubernetes:core/v1:Secret::nixie-backup',
      'kubernetes:batch/v1:CronJob::nixie-backup',
    ];

    expect(
      moved.map((key) => ctx.stub.registered.filter((registered) => registered === key).length),
    ).toStrictEqual(moved.map(() => 1));

    expect(ctx.stub.registered).toContain('heynixie:k8s:Nixie::nixie');

    // the component passes the provider down, and the default provider would replace each child
    expect(
      moved.map((key) => ctx.stub.providers.get(key)?.includes('pulumi:providers:kubernetes::k3s')),
    ).toStrictEqual(moved.map(() => true));

    expect(
      statefulSet.spec.volumeClaimTemplates.map((claim) => claim.spec.storageClassName),
    ).toStrictEqual(['local-path-retain']);

    expect(cronJob.spec).toStrictEqual({ schedule: '0 4 * * *', timeZone: 'Australia/Melbourne' });

    if (phase !== undefined) {
      await ctx.stub.whenRegistered(target);

      expect(ctx.stub.inputs.get(target)).toMatchObject({
        metadata: {
          namespace: 'nixie',
          name: 'nixie-data',
          annotations: {
            'kubernetes.io/change-cause': `nixie.phase=${phase}`,
            'pulumi.com/skipAwait': 'true',
          },
        },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'local-path-retain',
          resources: { requests: { storage: '10Gi' } },
        },
      });
    }

    expect(ctx.stub.registered.includes(target)).toBe(phase !== undefined);

    const transforms = ctx.stub.transforms.get('heynixie:k8s:Nixie::nixie') ?? [];
    const stopped = phase === 'stopped';

    expect(ingress.stopped !== undefined).toBe(stopped);

    expect(
      ctx.stub.registered
        .filter((key) => key.startsWith('kubernetes:core/v1:Namespace::'))
        .toSorted(),
    ).toStrictEqual([
      'kubernetes:core/v1:Namespace::nixie',
      'kubernetes:core/v1:Namespace::nixie-ingress',
    ]);

    const count = stopped ? 2 : 1;

    expect(transforms).toHaveLength(count);

    for (const name of ['nixie', 'nixie-web']) {
      expect(ctx.stub.inputs.get(`kubernetes:core/v1:Service::${name}`)).toMatchObject({
        spec: { selector: { app: name } },
      });
    }

    expect(ctx.stub.inputs.get('kubernetes:batch/v1:CronJob::nixie-backup')).toMatchObject({
      spec: {
        jobTemplate: {
          spec: {
            template: {
              spec: {
                volumes: expect.arrayContaining([
                  { name: 'state', persistentVolumeClaim: { claimName: 'data-nixie-0' } },
                ]),
              },
            },
          },
        },
      },
    });

    const ingresses = ctx.stub.registered.filter((key) =>
      key.startsWith('kubernetes:networking.k8s.io/v1:Ingress::'),
    );

    expect(ingresses).toStrictEqual(['kubernetes:networking.k8s.io/v1:Ingress::nixie']);
  },
);

test("it registers nixie's StatefulSet and web Deployment while the backup's pull Secret has not finished", async () => {
  const ctx = await setupTest(['kubernetes:core/v1:Secret::nixie-ghcr-pull']);

  createNixie(
    ctx.cluster,
    {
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
      backup: {
        image:
          'ghcr.io/zgeoff/nixie-backup:0.43.0@sha256:2222222222222222222222222222222222222222222222222222222222222222',
        pullCredential: { username: 'octo-puller', token: output('fake-pull-token') },
        secrets: {
          dataRepository: output('s3:https://r2.example.test/data'),
          dataPassword: output('fake-data-password'),
          keyRepository: output('s3:https://r2.example.test/keys'),
          keyPassword: output('fake-key-password'),
          accessKeyID: output('fake-access-key-id'),
          secretAccessKey: output('fake-secret-access-key'),
        },
      },
    },
    {
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
      routesNamespaces: ['nixie'],
    },
    () => 'fixture: true',
  );

  await ctx.stub.whenRegistered('kubernetes:core/v1:Secret::nixie-ghcr-pull');

  // the kit's web Deployment waits for the StatefulSet, so only the pull Secret stays held
  ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');
  ctx.stub.releaseKey('kubernetes:apps/v1:StatefulSet::nixie');

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
  await ctx.stub.whenRegistered('kubernetes:apps/v1:Deployment::nixie-web');

  expect(ctx.stub.registered).toIncludeAllMembers([
    'kubernetes:apps/v1:StatefulSet::nixie',
    'kubernetes:apps/v1:Deployment::nixie-web',
  ]);
});

test("it makes only the backup CronJob among the kit's resources wait for the backup's pull Secret", async () => {
  const ctx = await setupTest();

  createNixie(
    ctx.cluster,
    {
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
      backup: {
        image:
          'ghcr.io/zgeoff/nixie-backup:0.43.0@sha256:2222222222222222222222222222222222222222222222222222222222222222',
        pullCredential: { username: 'octo-puller', token: output('fake-pull-token') },
        secrets: {
          dataRepository: output('s3:https://r2.example.test/data'),
          dataPassword: output('fake-data-password'),
          keyRepository: output('s3:https://r2.example.test/keys'),
          keyPassword: output('fake-key-password'),
          accessKeyID: output('fake-access-key-id'),
          secretAccessKey: output('fake-secret-access-key'),
        },
      },
    },
    {
      zoneID: output('zone'),
      kubeconfig: output('kubeconfig-for-tests'),
      routesNamespaces: ['nixie'],
    },
    () => 'fixture: true',
  );

  ctx.stub.release();

  await ctx.stub.whenRegistered('heynixie:k8s:Nixie::nixie');

  const [transform, ...rest] = ctx.stub.transforms.get('heynixie:k8s:Nixie::nixie') ?? [];

  const kitWait = new DependencyResource(
    'urn:pulumi:test::geoff-cloud::command:local:Command::nixie-sandbox-images',
  );

  const provider = new DependencyProviderResource(
    'urn:pulumi:test::geoff-cloud::pulumi:providers:kubernetes::k3s::k3s-id',
  );

  const cronJob = await transform?.({
    custom: true,
    type: 'kubernetes:batch/v1:CronJob',
    name: 'nixie-backup',
    props: { metadata: { name: 'nixie-backup' } },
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

  expect(rest).toStrictEqual([]);
  expect(cronJob?.props).toStrictEqual({ metadata: { name: 'nixie-backup' } });
  expect(cronJob?.opts.provider).toBe(provider);

  expect(urns).toStrictEqual([
    'urn:pulumi:test::geoff-cloud::command:local:Command::nixie-sandbox-images',
    'urn:pulumi:test::geoff-cloud::kubernetes:core/v1:Secret::nixie-ghcr-pull',
  ]);

  expect(statefulSet?.props).toStrictEqual({ metadata: { name: 'nixie' } });
  expect(statefulSet?.opts.provider).toBe(provider);
  expect(statefulSet?.opts.dependsOn).toStrictEqual([kitWait]);
});
