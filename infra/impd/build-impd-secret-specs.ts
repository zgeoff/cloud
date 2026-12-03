import type { SecretArgs } from '@impz/pulumi';
import type { Exposure, Topology } from '@zgeoff/cloud-topology';
import type { ImpdInputs, ImpdSecretName } from '../inputs/index.ts';
import { getExposurePort } from '../shared/get-exposure-port.ts';

interface ImpdSecretSpec {
  readonly name: ImpdSecretName;
  readonly args: SecretArgs;
}

// Each binding matches the one impd holds, rule for rule: a change to any field, an upstream's port
// included, rebinds the secret, which deletes its grants on every imp outside the program.
export function buildImpdSecretSpecs(
  values: ImpdInputs['secretValues'],
  topology: Readonly<Topology>,
  exposure: Readonly<Exposure>,
): ImpdSecretSpec[] {
  // each relay listens on imp-host's bridge, so the broker reaches it from inside imp-host
  const relayURL = (entry: string): string =>
    `http://${topology.podman.bridgeAddress}:${getExposurePort(exposure, entry)}`;

  const bindings: readonly (readonly [ImpdSecretName, SecretArgs['binding']])[] = [
    [
      'boxxy',
      buildBearerBinding('boxxy.imp.internal', {
        upstream: relayURL('boxxy-worker-relay'),
        identity: true,
      }),
    ],
    ['boxxy-github-token', { preset: 'github' }],
    [
      'pepys-telemetry',
      buildBearerBinding('pepys.imp.internal', {
        upstream: relayURL('pepys-ingest-relay'),
        identity: true,
      }),
    ],
    [
      'op-connect',
      buildBearerBinding('op-connect.imp.internal', {
        upstream: relayURL('onepassword-connect-relay'),
      }),
    ],
    ['preview-model', buildBearerBinding('api.anthropic.com', {})],
    [
      'preview-model-counted',
      buildBearerBinding('api.anthropic.com', { upstream: relayURL('preview-model-route') }),
    ],
    ['github-imp-agents', { preset: 'github' }],
    ['linear-imp-agents', buildBearerBinding('mcp.linear.app', {})],
  ];

  return bindings.map(([name, binding]) => ({
    name,
    args: { name, value: values[name], binding },
  }));
}

interface BearerRoute {
  readonly upstream?: string;
  readonly identity?: true;
}

function buildBearerBinding(host: string, route: BearerRoute): SecretArgs['binding'] {
  return { kind: 'static', rules: [{ host, header: 'authorization', scheme: 'bearer', ...route }] };
}
