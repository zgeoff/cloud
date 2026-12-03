import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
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
  );

  ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');

  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

  expect(ctx.stub.registered).not.toContain('kubernetes:core/v1:ConfigMap::nixie-backup-config');
});

test("it runs nixie through the kit's component on the cluster provider, with the retained volume class and the nightly backup schedule, and registers each moved resource once", async () => {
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
  );

  ctx.stub.release();

  await ctx.stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-backup');
  await ctx.stub.whenRegistered('kubernetes:apps/v1:Deployment::nixie-web');
  await ctx.stub.whenRegistered('kubernetes:networking.k8s.io/v1:Ingress::nixie');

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
});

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
  );

  await ctx.stub.whenRegistered('kubernetes:core/v1:Secret::nixie-ghcr-pull');

  // the kit's web Deployment waits for the StatefulSet, so only the pull Secret stays held
  ctx.stub.releaseKey('command:local:Command::nixie-sandbox-images');
  ctx.stub.releaseKey('kubernetes:apps/v1:StatefulSet::nixie');

  // a failed write of the pull Secret must not hold nixie's roll, so both register while it is held
  await ctx.stub.whenRegistered('kubernetes:apps/v1:StatefulSet::nixie');
  await ctx.stub.whenRegistered('kubernetes:apps/v1:Deployment::nixie-web');

  expect(ctx.stub.registered).toIncludeAllMembers([
    'kubernetes:apps/v1:StatefulSet::nixie',
    'kubernetes:apps/v1:Deployment::nixie-web',
  ]);
});
