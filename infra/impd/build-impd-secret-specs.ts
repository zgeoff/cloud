import type { SecretArgs } from '@impz/pulumi';
import type { Exposure, Topology } from '@zgeoff/cloud-topology';
import type { GithubAppIDs, ImpdInputs, ImpdSecretName } from '../inputs/index.ts';
import { getExposurePort } from '../shared/get-exposure-port.ts';
import type { ImpdResourceOrigin } from './build-impd-resource-options.ts';

interface ImpdSecretSpec {
  readonly name: ImpdSecretName;
  readonly args: SecretArgs;
  readonly origin: ImpdResourceOrigin;
}

// the secrets the program created in impd; it adopted every other one from impd
const createdSecrets: ReadonlySet<ImpdSecretName> = new Set([
  'boxxy-imp-door',
  'nixie-preview-model',
  'stickybeak',
  'gh-read',
  'gh-build',
]);

// Each binding matches the one impd holds, rule for rule: a change to any field, an upstream's port
// included, rebinds the secret, which deletes its grants on every imp outside the program.
export function buildImpdSecretSpecs(
  values: ImpdInputs['secretValues'],
  githubApp: Readonly<GithubAppIDs>,
  topology: Readonly<Topology>,
  exposure: Readonly<Exposure>,
): ImpdSecretSpec[] {
  // each relay listens on imp-host's bridge, so the broker reaches it from inside imp-host
  const relayURL = (entry: string): string =>
    `http://${topology.podman.bridgeAddress}:${getExposurePort(exposure, entry)}`;

  const bindings: readonly (readonly [ImpdSecretName, SecretArgs['binding']])[] = [
    // The value is a filler bearer that no caller holds, and the server ignores it: only the
    // imp-identity header the broker adds names the imp.
    [
      'boxxy-imp-door',
      buildBearerBinding(topology.boxxy.brokerHost, {
        upstream: relayURL('boxxy-imp-relay'),
        identity: true,
      }),
    ],

    // the agents' API token, which the server checks against its hash, so an imp never holds it
    [
      'stickybeak',
      buildBearerBinding(topology.stickybeak.brokerHost, {
        upstream: relayURL('stickybeak-relay'),
      }),
    ],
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

    // no upstream, so the broker sends a stickybeak preview's model calls straight to the provider
    ['nixie-preview-model', buildBearerBinding('api.anthropic.com', {})],
    ['github-imp-agents', { preset: 'github' }],
    ['linear-imp-agents', buildBearerBinding('mcp.linear.app', {})],

    // Each GitHub App role is its own secret with its own copy of the App's key (impz decision
    // record 0004). A change to a role's permissions or IDs rebinds it, which revokes it from every
    // imp.
    [
      'gh-read',
      buildGithubAppBinding(githubApp, {
        contents: 'read',
        pull_requests: 'read',
        issues: 'read',
        checks: 'read',
        statuses: 'read',
        metadata: 'read',
      }),
    ],
    [
      'gh-build',
      buildGithubAppBinding(githubApp, {
        contents: 'write',
        workflows: 'write',
        pull_requests: 'write',
        issues: 'write',
        actions: 'read',
        checks: 'read',
        statuses: 'read',
        metadata: 'read',
      }),
    ],
  ];

  return bindings.map(([name, binding]) => ({
    name,
    args: { name, value: values[name], binding },
    origin: createdSecrets.has(name) ? 'created' : 'adopted',
  }));
}

interface BearerRoute {
  readonly upstream?: string;
  readonly identity?: true;
}

function buildBearerBinding(host: string, route: BearerRoute): SecretArgs['binding'] {
  return { kind: 'static', rules: [{ host, header: 'authorization', scheme: 'bearer', ...route }] };
}

type GithubAppPermission = 'read' | 'write' | 'admin';

function buildGithubAppBinding(
  githubApp: Readonly<GithubAppIDs>,
  permissions: Readonly<Record<string, GithubAppPermission>>,
): SecretArgs['binding'] {
  return {
    kind: 'github-app',
    githubApp: {
      clientId: githubApp.clientID,
      permissions,
    },
  };
}
