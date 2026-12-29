import { Image, Provider, Secret, Token } from '@impz/pulumi';
import { ResourceHook } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import type { HomeImpdInputs, ImpdSecretName } from '../inputs/index.ts';
import { buildImpdResourceOptions } from './build-impd-resource-options.ts';
import { buildImpdSecretSpecs } from './build-impd-secret-specs.ts';
import { requireHomeUbuntuRef } from './require-home-ubuntu-ref.ts';

const shared = new Set<ImpdSecretName>([
  'github-imp-agents',
  'linear-imp-agents',
  'gh-read',
  'gh-build',
  'op-connect',
  'pepys-telemetry',
  'stickybeak',
]);

// These credentials stay with their holders, as on OVH. impd refreshes the ChatGPT login itself.
const privateSecrets = ['claude-setup-token', 'codex-chatgpt', 'files-upload'];

export function createHomeImpd(inputs: HomeImpdInputs) {
  const home = topology.tailnet.nodes.geoffcloudHome;

  const provider = new Provider('impd-home', {
    url: `http://${home.address}:${home.impdPort}`,
    token: inputs.homeToken,
  });

  // Pulumi can follow an import with an update in the same apply. Stop the write even if
  // impd changed after preview. Remove the hooks per resource when reviewing its first change.
  const refuseWrite = new ResourceHook(
    'import-home-impd',
    (args) => {
      throw new Error(`Review ${args.name} on geoffcloud-home. Adoption must not write to impd.`);
    },
    { onDryRun: true },
  );

  const adopt = (name: string) => ({
    ...buildImpdResourceOptions(provider, name, 'adopted'),
    protect: true,
    hooks: { beforeCreate: [refuseWrite], beforeUpdate: [refuseWrite] },
  });

  const specs = buildImpdSecretSpecs(
    inputs.secretValues,
    inputs.githubApp,
    topology,
    exposure,
  ).filter((spec) => shared.has(spec.name));

  const grafana = 'grafana-mcp-agents';

  const secrets = [
    ...specs,
    {
      name: grafana,
      args: {
        name: grafana,
        value: inputs.grafanaToken,
        binding: {
          kind: 'static',
          rules: [
            {
              host: 'grafana.imp.internal',
              header: 'authorization',
              scheme: 'bearer',
              upstream: `http://${topology.podman.bridgeAddress}:${topology.grafanaMCPAgents.homeServerRelayPort}`,
            },
          ],
        },
      },
    },
  ].map(
    (spec) =>
      new Secret(`home-${spec.name}`, spec.args, {
        ...adopt(spec.name),

        // impd never returns a value. Without this, the import also writes the vault copy.
        ignoreChanges: ['value'],
      }),
  );

  const tokens = ['agent-image-build', 'cli-home-pc', 'atc-home'].map(
    (name) =>
      new Token(
        `home-${name}`,
        {
          name,
          scope: 'manage',
          ...(name === 'atc-home'
            ? {
                imps: ['harness-*'],
                grantable: [...privateSecrets, ...secrets.map((entry) => entry.ref)],
              }
            : {}),
        },
        adopt(name),
      ),
  );

  // impd reserves imp-builder. The host's build timer owns the locally built images and agent alias.
  const ubuntu = Image.get('existing-home-ubuntu', 'ubuntu', { provider });

  const image = new Image(
    'home-ubuntu',
    {
      name: 'ubuntu',
      source: {
        ref: ubuntu.digest.apply(requireHomeUbuntuRef),
      },
    },
    adopt('ubuntu'),
  );

  return { secrets, tokens, image };
}
