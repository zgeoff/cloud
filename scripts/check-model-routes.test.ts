import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkModelRoutes } from './check-model-routes.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'check-model-routes-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(root, 'deploy/nixie'), { recursive: true });
  await mkdir(join(root, 'nixos/hosts/geoffcloud'), { recursive: true });

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    printOut,
    printErr,
    run: async (args: readonly string[] = [root]) => ({
      exitCode: await checkModelRoutes({ args, printOut, printErr }),
      out: printOut.mock.calls,
      err: printErr.mock.calls,
    }),
    writeProfiles: (yaml: string) => writeFile(join(root, 'deploy/nixie/config.yaml'), yaml),
    writeRoutes: (routes: unknown) =>
      writeFile(join(root, 'nixos/hosts/geoffcloud/model-routes.json'), JSON.stringify(routes)),
  };
}

test('it passes when each pinned profile has a route of its ID with the same pin', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(`models:
  profiles:
    sample-direct:
      api: anthropic-messages
    sample-pinned:
      api: anthropic-messages
      provider_pin: sample-provider/eu
`);

  await ctx.writeRoutes({
    'sample-pinned': { model: 'sample/pinned', providerPin: 'sample-provider/eu' },
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    out: [['check-model-routes: 2 profiles each agree with 1 routes on provider pin\n']],
    err: [],
  });
});

test('it fails for a pinned profile with no route of its ID', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(`models:
  profiles:
    sample-pinned:
      api: anthropic-messages
      provider_pin: sample-provider/eu
`);

  await ctx.writeRoutes({});

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    out: [],
    err: [
      [
        'check-model-routes: profile sample-pinned has a provider_pin but no route of that ID (nixos/hosts/geoffcloud/model-routes.json)\n',
      ],
    ],
  });
});

test('it fails for a route that pins another provider than its profile', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(`models:
  profiles:
    sample-pinned:
      api: anthropic-messages
      provider_pin: sample-provider/eu
`);

  await ctx.writeRoutes({
    'sample-pinned': { model: 'sample/pinned', providerPin: 'other-provider' },
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    out: [],
    err: [
      [
        "check-model-routes: route sample-pinned pins other-provider, but the profile's provider_pin is sample-provider/eu (nixos/hosts/geoffcloud/model-routes.json)\n",
      ],
    ],
  });
});

test('it fails for a route whose profile pins no provider', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(`models:
  profiles:
    sample-direct:
      api: anthropic-messages
`);

  await ctx.writeRoutes({
    'sample-direct': { model: 'sample/direct', providerPin: 'sample-provider/eu' },
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    out: [],
    err: [
      [
        "check-model-routes: route sample-direct pins sample-provider/eu, but the profile's provider_pin is unset (nixos/hosts/geoffcloud/model-routes.json)\n",
      ],
    ],
  });
});

test('it fails for a route with no provider pin', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(`models:
  profiles:
    sample-pinned:
      api: anthropic-messages
      provider_pin: sample-provider/eu
`);

  await ctx.writeRoutes({ 'sample-pinned': { model: 'sample/pinned' } });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    out: [],
    err: [
      [
        'check-model-routes: give each route in nixos/hosts/geoffcloud/model-routes.json a providerPin\n',
      ],
    ],
  });
});

test('it fails when the nixie config has no profiles', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles('models: {}\n');
  await ctx.writeRoutes({});

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    out: [],
    err: [['check-model-routes: found no models.profiles in deploy/nixie/config.yaml\n']],
  });
});

test('it refuses more than one argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['.', 'extra']);

  expect(result).toStrictEqual({
    exitCode: 2,
    out: [],
    err: [['usage: check-model-routes.ts [repo root]\n']],
  });
});

test('it passes for the checked-in profiles and routes', async () => {
  const ctx = await setupTest();
  const result = await ctx.run([join(import.meta.dir, '..')]);

  expect(result).toStrictEqual({
    exitCode: 0,
    out: [[expect.toStartWith('check-model-routes: ')]],
    err: [],
  });
});
