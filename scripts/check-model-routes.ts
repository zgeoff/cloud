import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '@zgeoff/std';
import { collectRouteProblems } from './collect-route-problems.ts';
import type { NixieProfile } from './collect-route-problems.ts';
import { parseGatewayRoutes } from './parse-gateway-routes.ts';

export interface CheckModelRoutesOptions {
  readonly args: readonly string[];
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const usage = 'usage: check-model-routes.ts [repo root]\n';
const nixieConfigFile = 'deploy/nixie/config.yaml';
const hostConfigFile = 'nixos/hosts/geoffcloud/configuration.nix';

export async function checkModelRoutes(
  options: Readonly<CheckModelRoutesOptions>,
): Promise<number> {
  if (options.args.length > 1) {
    options.printErr(usage);

    return 2;
  }

  const root = options.args[0] ?? '.';

  const nixieConfig = await readFile(join(root, nixieConfigFile), 'utf8');
  const hostConfig = await readFile(join(root, hostConfigFile), 'utf8');

  const profiles = parseProfiles(nixieConfig);
  const routes = parseGatewayRoutes(hostConfig);

  if (profiles === undefined || routes === undefined) {
    options.printErr(
      `check-model-routes: found no ${profiles === undefined ? `models.profiles in ${nixieConfigFile}` : `routes block of services.model-gateway in ${hostConfigFile}`}\n`,
    );

    return 1;
  }

  const problems = collectRouteProblems(profiles, routes);

  if (problems.length > 0) {
    options.printErr(
      problems.map((problem) => `check-model-routes: ${problem} (${hostConfigFile})\n`).join(''),
    );

    return 1;
  }

  options.printOut(
    `check-model-routes: ${profiles.length} profiles each have a route with the same ID and provider pin\n`,
  );

  return 0;
}

function parseProfiles(yamlText: string): readonly NixieProfile[] | undefined {
  const config: unknown = Bun.YAML.parse(yamlText);
  const models = isRecord(config) ? config['models'] : undefined;
  const profiles = isRecord(models) ? models['profiles'] : undefined;

  if (!isRecord(profiles)) {
    return undefined;
  }

  return Object.entries(profiles).map(([id, profile]) => {
    const pin = isRecord(profile) ? profile['provider_pin'] : undefined;

    return { id, providerPin: typeof pin === 'string' ? pin : undefined };
  });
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
