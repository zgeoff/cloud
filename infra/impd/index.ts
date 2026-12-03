import { readFileSync } from 'node:fs';
import { Provider, Secret, Token } from '@impz/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import type { ImpdInputs, ImpdSecretName } from '../inputs/index.ts';
import { buildImpdResourceOptions } from './build-impd-resource-options.ts';
import { buildImpdSecretSpecs } from './build-impd-secret-specs.ts';
import { buildImpdTokenSpecs } from './build-impd-token-specs.ts';
import { collectNixieModelSecretNames } from './collect-nixie-model-secret-names.ts';

const nixieConfigURL = new URL('../../deploy/nixie/config.yaml', import.meta.url);

interface ImpdResources {
  readonly secrets: readonly Secret[];
  readonly tokens: readonly Token[];
}

// impd's secrets and tokens that the program owns
export function createImpd(inputs: ImpdInputs): ImpdResources {
  const provider = new Provider('impd', {
    url: `https://${topology.imp.apiHost}`,
    token: inputs.token,
  });

  const secrets = new Map(
    buildImpdSecretSpecs(inputs.secretValues, topology, exposure).map((spec) => [
      spec.name,
      new Secret(spec.name, spec.args, buildImpdResourceOptions(provider, spec.name)),
    ]),
  );

  const getRef = (name: ImpdSecretName) => {
    const secret = secrets.get(name);

    if (secret === undefined) {
      throw new Error(`the program declares no impd secret ${name}`);
    }

    return secret.ref;
  };

  const nixieModelSecretNames = collectNixieModelSecretNames(readFileSync(nixieConfigURL, 'utf8'));

  const tokens = buildImpdTokenSpecs(getRef, nixieModelSecretNames).map(
    (spec) => new Token(spec.name, spec, buildImpdResourceOptions(provider, spec.name)),
  );

  return { secrets: [...secrets.values()], tokens };
}
