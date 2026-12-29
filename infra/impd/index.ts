import { Image, Provider, Secret, Token, getIdentityJwksOutput } from '@impz/pulumi';
import { secret as markSecret } from '@pulumi/pulumi';
import type { Output } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import type { ImpdInputs, ImpdSecretName } from '../inputs/index.ts';
import { boxxyNames } from '../shared/boxxy-names.ts';
import { nixieModelGuestName } from '../shared/nixie-model-guest-name.ts';
import { stickybeakMachineSecrets } from '../shared/stickybeak-machine-secrets.ts';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { buildImpdResourceOptions } from './build-impd-resource-options.ts';
import { buildImpdSecretSpecs } from './build-impd-secret-specs.ts';
import { buildImpdTokenSpecs } from './build-impd-token-specs.ts';
import { requireTokenSecret } from './require-token-secret.ts';

export { createHomeImpd } from './create-home-impd.ts';

interface ImpdResources {
  readonly secrets: readonly Secret[];
  readonly tokens: readonly Token[];
  readonly nixieModelGuest?: Image;

  readonly stickybeakImpd?: { readonly image: Image; readonly token: Output<string> };

  // set while the stack declares boxxy
  readonly boxxyImpd?: { readonly token: Output<string> };

  // impd's identity trust document as `impz identity jwks` prints it, read through impd's API: the
  // workloads that verify the tokens of impd's imps trust these keys
  readonly identityTrustDocument: Output<string>;
}

// impd's secrets, tokens and images that the program owns, and its identity trust document
export function createImpd(
  inputs: ImpdInputs,
  stickybeakMachineImageRef: string | undefined,
  modelGuestRef?: string,
  declaresBoxxy = false,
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

  const nixieModelGuest =
    modelGuestRef === undefined ? undefined : createNixieModelGuest(provider, modelGuestRef);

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

  const stickybeakToken =
    stickybeakMachineImage === undefined
      ? undefined
      : new Token(
          stickybeakNames.token,
          {
            name: stickybeakNames.token,
            grants: [{ scope: 'manage', on: { projects: [stickybeakNames.project] } }],
            grantable: Object.values(stickybeakMachineSecrets).map((entry) =>
              getRef(entry.impzSecret),
            ),
          },
          buildImpdResourceOptions(provider, stickybeakNames.token, 'created'),
        );

  const boxxyToken = declaresBoxxy
    ? new Token(
        boxxyNames.token,
        {
          name: boxxyNames.token,
          grants: [{ scope: 'manage', on: { projects: [boxxyNames.reviewsProject] } }],
          grantable: ['codex-chatgpt', 'claude-setup-token', getRef('gh-read')],
        },
        buildImpdResourceOptions(provider, boxxyNames.token, 'created'),
      )
    : undefined;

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
    ...(nixieModelGuest === undefined ? {} : { nixieModelGuest }),
    ...(stickybeakMachineImage === undefined || stickybeakToken === undefined
      ? {}
      : {
          stickybeakImpd: {
            image: stickybeakMachineImage,
            token: markSecret(
              stickybeakToken.secret.apply((value) =>
                requireTokenSecret(value, stickybeakNames.token),
              ),
            ),
          },
        }),
    ...(boxxyToken === undefined
      ? {}
      : {
          boxxyImpd: {
            token: markSecret(
              boxxyToken.secret.apply((value) => requireTokenSecret(value, boxxyNames.token)),
            ),
          },
        }),
    identityTrustDocument,
  };
}

// Only the apply's provider can stage the upstream Bun image. The workload token stays scoped.
function createNixieModelGuest(provider: Provider, ref: string): Image {
  const name = nixieModelGuestName(ref);

  return new Image(
    name,
    { name, pinned: true, source: { ref } },
    buildImpdResourceOptions(provider, name, 'created'),
  );
}
