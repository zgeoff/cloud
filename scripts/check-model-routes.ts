import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '@zgeoff/std';

export interface CheckModelRoutesOptions {
  readonly args: readonly string[];
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const usage = 'usage: check-model-routes.ts [repo root]\n';
const nixieConfigFile = 'deploy/nixie/config.yaml';
const routesFile = 'nixos/hosts/geoffcloud/model-routes.json';

// A pinned profile with no route fails every call, and a route on another provider bills that
// provider's price. Routes of unpinned profiles live in configuration.nix, which this leaves alone.
export async function checkModelRoutes(
  options: Readonly<CheckModelRoutesOptions>,
): Promise<number> {
  if (options.args.length > 1) {
    options.printErr(usage);

    return 2;
  }

  const root = options.args[0] ?? '.';

  const profilesText = await readFile(join(root, nixieConfigFile), 'utf8');
  const routesText = await readFile(join(root, routesFile), 'utf8');

  const profiles = parseProfiles(profilesText);
  const pins = parseRoutePins(routesText);

  if (profiles === undefined) {
    options.printErr(`check-model-routes: found no models.profiles in ${nixieConfigFile}\n`);

    return 1;
  }

  if (pins === undefined) {
    options.printErr(`check-model-routes: give each route in ${routesFile} a providerPin\n`);

    return 1;
  }

  const problems = profiles.flatMap(([id, profilePin]) => {
    const hasRoute = pins.has(id);
    const routePin = pins.get(id);

    if (!hasRoute) {
      return profilePin === undefined
        ? []
        : [`profile ${id} has a provider_pin but no route of that ID`];
    }

    return routePin === profilePin
      ? []
      : [
          `route ${id} pins ${routePin ?? 'no provider'}, but the profile's provider_pin is ${profilePin ?? 'unset'}`,
        ];
  });

  if (problems.length > 0) {
    options.printErr(
      problems.map((problem) => `check-model-routes: ${problem} (${routesFile})\n`).join(''),
    );

    return 1;
  }

  options.printOut(
    `check-model-routes: ${profiles.length} profiles each agree with ${pins.size} routes on provider pin\n`,
  );

  return 0;
}

function parseProfiles(
  yamlText: string,
): readonly (readonly [string, string | undefined])[] | undefined {
  const config: unknown = Bun.YAML.parse(yamlText);
  const models = isRecord(config) ? config['models'] : undefined;
  const profiles = isRecord(models) ? models['profiles'] : undefined;

  if (!isRecord(profiles)) {
    return undefined;
  }

  return Object.entries(profiles).map(([id, profile]) => {
    const pin = isRecord(profile) ? profile['provider_pin'] : undefined;

    return [id, typeof pin === 'string' ? pin : undefined] as const;
  });
}

function parseRoutePins(jsonText: string): ReadonlyMap<string, string> | undefined {
  const routes: unknown = JSON.parse(jsonText);

  if (!isRecord(routes)) {
    return undefined;
  }

  const pins = new Map<string, string>();

  for (const [id, route] of Object.entries(routes)) {
    const pin = isRecord(route) ? route['providerPin'] : undefined;

    if (typeof pin !== 'string') {
      return undefined;
    }

    pins.set(id, pin);
  }

  return pins;
}

if (import.meta.main) {
  process.exitCode = await checkModelRoutes({
    args: process.argv.slice(2),
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
