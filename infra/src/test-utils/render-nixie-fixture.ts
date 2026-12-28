import { createNixie } from '@heynixie/pulumi-k8s';
import { output, runtime } from '@pulumi/pulumi';
import { z } from 'zod';
import { buildNixieV2Args } from '../../cluster/build-nixie-v2-args.ts';
import { createClusterProvider } from '../../cluster/create-cluster-provider.ts';
import { buildMockNixieInputs } from './build-mock-nixie-inputs.ts';
import { buildStubResourceMocks } from './build-stub-resource-mocks.ts';

// The fixture runs this in a separate Bun process so its Pulumi mocks stay local to the render.
const settings = z.object({
  phase: z.literal('v2'),
  hostname: z.string(),
  ownerZone: z.string(),
  image: z.string(),
  backupImage: z.string(),
  codeImage: z.string(),
  computerImage: z.string(),
  drawImage: z.string(),
  modelGuestImage: z.string(),
});

const stack = z.object({ config: z.object({ 'geoff-cloud:nixie': settings }) });
const path = z.string().parse(process.argv[2]);

const source = await Bun.file(path).text();

const pins = stack.parse(Bun.YAML.parse(source)).config['geoff-cloud:nixie'];
const fixture = buildMockNixieInputs();

const stub = buildStubResourceMocks([], {
  'kubernetes:core/v1:PersistentVolumeClaim::nixie-imported-data': {
    metadata: { name: 'nixie-data', namespace: 'nixie', uid: fixture.importedClaimUID },
  },
});

await runtime.setMocks(stub.mocks, 'cloud', 'fixture');

const provider = createClusterProvider('test', { kubeconfig: output('fixture') });

const args = buildNixieV2Args(provider, output('nixie'), {
  ...fixture,
  config: pins,
  backup: { ...fixture.backup, image: pins.backupImage },
});

createNixie('nixie', args, { provider });

await stub.whenRegistered('kubernetes:batch/v1:CronJob::nixie-backup');

const config = z.object({ data: z.object({ 'config.yaml': z.string() }) });
const rendered = config.parse(stub.inputs.get('kubernetes:core/v1:ConfigMap::nixie-config'));

process.stdout.write(
  JSON.stringify({
    image: pins.image,
    config: rendered.data['config.yaml'],
    expected: JSON.stringify({
      model: pins.modelGuestImage,
      code: pins.codeImage,
      computer: pins.computerImage,
      draw: pins.drawImage,
    }),
  }),
);
