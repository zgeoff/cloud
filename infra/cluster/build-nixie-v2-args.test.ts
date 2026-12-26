import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime, secret } from '@pulumi/pulumi';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildNixieV2Args } from './build-nixie-v2-args.ts';
import { createClusterProvider } from './create-cluster-provider.ts';
import { createNixieV2Target } from './create-nixie-v2-target.ts';

async function setupTest() {
  const claim = 'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data';

  const stub = buildStubResourceMocks([], {
    [claim]: { metadata: { name: 'nixie-data', namespace: 'nixie', uid: 'imported' } },
  });

  await runtime.setMocks(stub.mocks, 'cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = createClusterProvider('test', { kubeconfig: output('fixture') });
  const target = createNixieV2Target(cluster, output('nixie'), 'offline', cluster);

  await resolveOutput(target.claim.metadata);

  return { stub, target, claim };
}

test('it adds only a retained claim in the existing namespace', async () => {
  const ctx = await setupTest();

  expect(ctx.stub.registered.filter((key) => key.startsWith('kubernetes:'))).toStrictEqual([
    ctx.claim,
  ]);

  expect(ctx.stub.inputs.get(ctx.claim)).toMatchObject({
    metadata: { namespace: 'nixie', name: 'nixie-data' },
    spec: { storageClassName: 'local-path-retain', accessModes: ['ReadWriteOnce'] },
  });
});

test('it passes the imported claim and separate backup paths to a future runtime', async () => {
  const ctx = await setupTest();

  const target = ctx.target;

  const args = buildNixieV2Args(
    target,
    'imported',
    {
      hostname: 'chat.example.test',
      dataRepository: secret('storage/nixie'),
    },
    {
      image: 'fixture',
      rootKey: secret('root'),
      ownerZone: 'UTC',
      impdURL: 'https://sandbox.example.test',
      impdToken: secret('fixture'),
      backup: {
        image: 'backup',
        secrets: {
          dataPassword: secret('data'),
          keyPassword: secret('keys'),
          accessKeyID: secret('id'),
          secretAccessKey: secret('access'),
        },
      },
    },
  );

  const claimName = await resolveOutput(args.claimName);

  expect(claimName).toBe('nixie-data');
  expect(args.origin).toBe('https://chat.example.test');

  const environment = args.backup.environment;

  const data = await resolveOutput(output(environment['NIXIE_BACKUP_DATA_REPOSITORY']));
  const keys = await resolveOutput(output(environment['NIXIE_BACKUP_KEY_REPOSITORY']));

  expect(data).toBe('storage/nixie-v2');
  expect(keys).toBe('storage/nixie-v2-keys');
});
