import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkModelRoutes } from './check-model-routes.ts';
import { parseGatewayRoutes } from './parse-gateway-routes.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'check-model-routes-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(root, 'deploy/nixie'), { recursive: true });
  await mkdir(join(root, 'nixos/hosts/geoffcloud'), { recursive: true });

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const profiles = `models:
  profiles:
    haiku-5-5:
      api: anthropic-messages
    gemini-4-carbon:
      api: anthropic-messages
      provider_pin: google-vertex/global
`;

  const routes = `      routes = {
        haiku-5-5 = anthropic "claude-haiku-5-5" haiku55;
        gemini-4-carbon = openrouter "google/gemini-4-carbon" "google-vertex/global" {
          input = 4;
        };
      };`;

  return {
    root,
    profiles,
    routes,
    printOut,
    printErr,
    run: () => checkModelRoutes({ args: [root], printOut, printErr }),
    writeProfiles: (yaml: string) => writeFile(join(root, 'deploy/nixie/config.yaml'), yaml),
    writeRoutes: (routesBlock: string) =>
      writeFile(
        join(root, 'nixos/hosts/geoffcloud/configuration.nix'),
        `{
  services.model-gateway =
    let
      openrouter = model: providerPin: prices: { };
    in
    {
      enable = true;
${routesBlock}
    };
}
`,
      ),
  };
}

test('it passes when each profile has a route of its ID and the same provider pin', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(ctx.profiles);
  await ctx.writeRoutes(ctx.routes);

  const exitCode = await ctx.run();

  expect(exitCode).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['check-model-routes: 2 profiles each have a route with the same ID and provider pin\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);
});

test('it fails for a profile that has no route', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(`${ctx.profiles}    muse-wonder:
      api: anthropic-messages
      provider_pin: google-vertex/global
`);

  await ctx.writeRoutes(ctx.routes);

  const exitCode = await ctx.run();

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'check-model-routes: profile muse-wonder has no gateway route of that ID (nixos/hosts/geoffcloud/configuration.nix)\n',
    ],
  ]);
});

test('it fails for a route whose provider pin differs from the profile', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(ctx.profiles.replace('google-vertex/global', 'azure'));
  await ctx.writeRoutes(ctx.routes);

  const exitCode = await ctx.run();

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      "check-model-routes: route gemini-4-carbon pins google-vertex/global, but the profile's provider_pin is azure (nixos/hosts/geoffcloud/configuration.nix)\n",
    ],
  ]);
});

test('it fails for a route that pins a provider its profile does not', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(ctx.profiles.replace('      provider_pin: google-vertex/global\n', ''));
  await ctx.writeRoutes(ctx.routes);

  const exitCode = await ctx.run();

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      "check-model-routes: route gemini-4-carbon pins google-vertex/global, but the profile's provider_pin is unset (nixos/hosts/geoffcloud/configuration.nix)\n",
    ],
  ]);
});

test('it fails when the host configuration holds no routes block it knows', async () => {
  const ctx = await setupTest();

  await ctx.writeProfiles(ctx.profiles);
  await ctx.writeRoutes('      routesFromElsewhere = { };');

  const exitCode = await ctx.run();

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'check-model-routes: found no routes block of services.model-gateway in nixos/hosts/geoffcloud/configuration.nix\n',
    ],
  ]);
});

test('it passes for the checked-in profiles and routes', async () => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const exitCode = await checkModelRoutes({
    args: [join(import.meta.dir, '..')],
    printOut,
    printErr,
  });

  expect(printErr.mock.calls).toStrictEqual([]);
  expect(exitCode).toBe(0);
});

test('#parseGatewayRoutes reads a pin from an entry that wraps its helper onto the next line', () => {
  const nix = `      routes = {
        muse-spark-1-3 =
          openrouter "meta/muse-spark-1.3" "google-vertex/global" {
            input = 1.25;
          }
          // {
            limits = { day = 10; };
          };
        gpt-6-luna = {
          providerPin = "chatgpt";
        };
      };
`;

  expect(parseGatewayRoutes(nix)).toStrictEqual([
    { id: 'muse-spark-1-3', providerPin: 'google-vertex/global' },
    { id: 'gpt-6-luna', providerPin: 'chatgpt' },
  ]);
});

test('#parseGatewayRoutes reads no pin, and no entry, from a comment', () => {
  const nix = `      routes = {
        sample = {
          # providerPin = "expected";
          providerPin = "actual";
        };
        # ghost = { providerPin = "expected"; };
        wrapped = /* openrouter "x/y" "expected" { }; */ openrouter "x/y" "actual" { # "expected"
        };
        /*
        hidden = { providerPin = "expected"; };
        */
        hashed = { providerPin = "pin#1"; };
      };
`;

  expect(parseGatewayRoutes(nix)).toStrictEqual([
    { id: 'sample', providerPin: 'actual' },
    { id: 'wrapped', providerPin: 'actual' },
    { id: 'hashed', providerPin: 'pin#1' },
  ]);
});

test("#parseGatewayRoutes reads past a comment after an identifier that ends in ''", () => {
  const nix = `      routes = {
        sample = let sample'' = 1; in {
          # providerPin = "expected";
          providerPin = "actual";
        };
        quoted = { note = ''a # in an indented string''; providerPin = "actual"; };
      };
`;

  expect(parseGatewayRoutes(nix)).toStrictEqual([
    { id: 'sample', providerPin: 'actual' },
    { id: 'quoted', providerPin: 'actual' },
  ]);
});
