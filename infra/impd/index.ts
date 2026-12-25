import { Image, Provider, Secret, Token, getIdentityJwksOutput } from '@impz/pulumi';
import type { Output } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import type { ImpdInputs, ImpdSecretName } from '../inputs/index.ts';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { buildImpdResourceOptions } from './build-impd-resource-options.ts';
import { buildImpdSecretSpecs } from './build-impd-secret-specs.ts';
import { buildImpdTokenSpecs } from './build-impd-token-specs.ts';

interface ImpdResources {
  readonly secrets: readonly Secret[];
  readonly tokens: readonly Token[];

  // the image that stickybeak's previews boot from, set while stickybeak deploys
  readonly stickybeakMachineImage?: Image;

  // impd's identity trust document as `impz identity jwks` prints it, read through impd's API: the
  // workloads that verify the tokens of impd's imps trust these keys
  readonly identityTrustDocument: Output<string>;
}

// impd's secrets, tokens and images that the program owns, and its identity trust document
export function createImpd(
  inputs: ImpdInputs,
  stickybeakMachineImageRef: string | undefined,
): ImpdResources {
  const provider = new Provider('impd', {
    url: `https://${topology.imp.apiHost}`,
    token: inputs.token,
  });

  const secrets = new Map(
    buildImpdSecretSpecs(inputs.secretValues, inputs.githubApp, topology, exposure).map((spec) => [
      spec.name,
      new Secret(spec.name, spec.args, buildImpdResourceOptions(provider, spec.name, spec.origin)),
    ]),
  );

  const getRef = (name: ImpdSecretName) => {
    const secret = secrets.get(name);

    if (secret === undefined) {
      throw new Error(`the program declares no impd secret ${name}`);
    }

    return secret.ref;
  };

  const tokens = buildImpdTokenSpecs(getRef).map(
    (spec) => new Token(spec.name, spec, buildImpdResourceOptions(provider, spec.name, 'adopted')),
  );

  // pinned, so impd never evicts it while no preview uses it; a new ref moves the name in place
  const stickybeakMachineImage =
    stickybeakMachineImageRef === undefined
      ? undefined
      : new Image(
          stickybeakNames.machineImage,
          {
            name: stickybeakNames.machineImage,
            pinned: true,
            source: { ref: stickybeakMachineImageRef },
          },
          buildImpdResourceOptions(provider, stickybeakNames.machineImage, 'created'),
        );

  const identityTrustDocument = getIdentityJwksOutput({ provider }).apply((result) =>
    JSON.stringify({
      issuer: result.document.issuer,
      keys: result.document.keys.map((key) => ({
        kty: key.kty,
        crv: key.crv,
        x: key.x,
        y: key.y,
        kid: key.kid,
        alg: key.alg,
        use: key.use,
      })),
      retire: result.document.retire.map((entry) => ({ kid: entry.kid, at: entry.at })),
    }),
  );

  return {
    secrets: [...secrets.values()],
    tokens,
    ...(stickybeakMachineImage === undefined ? {} : { stickybeakMachineImage }),
    identityTrustDocument,
  };
}
