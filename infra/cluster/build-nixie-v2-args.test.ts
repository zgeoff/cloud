import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import {
  buildMockNixieInputs,
  importedClaimUID,
} from '../src/test-utils/build-mock-nixie-inputs.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildNixieV2Args, requireImportedClaim } from './build-nixie-v2-args.ts';
import { createClusterProvider } from './create-cluster-provider.ts';
import { createNixieV2Target } from './create-nixie-v2-target.ts';

async function setupTest() {
  const claim = 'kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data';

  const stub = buildStubResourceMocks([], {
    'kubernetes:core/v1:PersistentVolumeClaim::nixie-imported-data': {
      metadata: { name: 'nixie-data', namespace: 'nixie', uid: importedClaimUID },
    },
  });

  await runtime.setMocks(stub.mocks, 'cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = createClusterProvider('test', { kubeconfig: output('fixture') });
  const target = createNixieV2Target(cluster, output('nixie'), cluster);

  await resolveOutput(target.claim.metadata);

  return { stub, target, claim, cluster };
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
  const args = buildNixieV2Args(ctx.cluster, target.namespace, buildMockNixieInputs());

  const claimName = await resolveOutput(args.claimName);

  expect(claimName).toBe('nixie-data');

  expect(args.settings).toMatchObject({
    wake_after: '15m',
    backup_every: '24h',
    memory_index_tokens: 8000,
    owner_zone: 'Australia/Sydney',
    model_image: `oven/bun:1.5.0-slim@sha256:${'4'.repeat(64)}`,
    code_image: `ghcr.io/zgeoff/nixie-code@sha256:${'3'.repeat(64)}`,
    computer_image: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    render_image: `ghcr.io/zgeoff/nixie-render@sha256:${'3'.repeat(64)}`,
    host_addresses: expect.any(Array),
    egress_deny: expect.any(Array),
  });

  expect(args.origin).toBe('https://chat.example.test');

  const environment = args.backup.environment;

  const data = await resolveOutput(output(environment['NIXIE_BACKUP_DATA_REPOSITORY']));
  const keys = await resolveOutput(output(environment['NIXIE_BACKUP_KEY_REPOSITORY']));

  expect(data).toBe('storage/nixie-v2');
  expect(keys).toBe('storage/nixie-v2-keys');
});

test.each(['', 'different'])(
  'it refuses an import UID of "%s" even on the right claim name',
  (uid) => {
    const metadata = { name: 'nixie-data', uid: importedClaimUID };

    expect(() => requireImportedClaim(metadata, uid)).toThrow('completed the offline import');
  },
);
