import type { input } from '@pulumi/kubernetes/types';
import { pepysWorkloads } from '../shared/pepys-workloads.ts';
import { podLabels } from '../shared/pod-labels.ts';
import { boxxyLabels } from './build-boxxy-spec.ts';

type NetworkPolicySpec = input.networking.v1.NetworkPolicySpec;

type NetworkPolicyPeer = input.networking.v1.NetworkPolicyPeer;

// one peer with both selectors: as two peers, they would admit every pod of the namespace
const boxxyServerPeer: NetworkPolicyPeer = {
  namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'boxxy' } },
  podSelector: { matchLabels: boxxyLabels },
};

// the shared tunnel's connector, which carries every public route of pepys and of the boxxy door
export const cloudflaredPeer: NetworkPolicyPeer = {
  namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'ingress' } },
  podSelector: { matchLabels: podLabels.cloudflared },
};

// nixie's Traefik, which carries the API's and the forwarders' tailnet routes; its chart sets the
// label
const nixieTraefikPeer: NetworkPolicyPeer = {
  namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'nixie-ingress' } },
  podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
};

export interface PepysRoutes {
  // the shared tunnel carries the API's /mcp and OAuth paths
  readonly isPublic: boolean;

  // nixie's Traefik carries every path of the API on the host's tailnet address
  readonly isTailnetRouted: boolean;

  // nixie's Traefik carries ingest's /forwarded/v1/logs alone on the host's tailnet address
  readonly isForwarderRouted: boolean;
}

// Each pepys pod admits only its callers. kube-router admits the node's own addresses before any
// policy, so a relay on the host still reaches a Service.
export function buildPepysNetworkPolicySpecs(
  routes: PepysRoutes,
): Readonly<Record<string, NetworkPolicySpec>> {
  const workloads = pepysWorkloads;

  return {
    // s2-lite keeps the log in Garage, and the backup reads every bucket
    [workloads.garage.name]: buildIngressPolicy(workloads.garage.labels, [
      { port: workloads.garage.s3Port, from: [toPeer(workloads.s2), toPeer(workloads.backup)] },
    ]),
    [workloads.s2.name]: buildIngressPolicy(workloads.s2.labels, [
      { port: workloads.s2.port, from: [toPeer(workloads.ingest), toPeer(workloads.host)] },
    ]),

    // the shared tunnel's cloudflared carries the public routes, and the boxxy server sends its
    // facts to a private one. A policy cannot tell one path from another, so Traefik reaches every
    // route of the port, and its Ingress alone keeps the name to the forwarders' route.
    [workloads.ingest.name]: buildIngressPolicy(workloads.ingest.labels, [
      {
        port: workloads.ingest.port,
        from: [cloudflaredPeer, boxxyServerPeer],
      },
      ...(routes.isForwarderRouted
        ? [{ port: workloads.ingest.port, from: [nixieTraefikPeer] }]
        : []),
    ]),

    // the boxxy server queries /rpc, which checks no caller; the tunnel carries only /mcp and the
    // OAuth paths
    [workloads.host.name]: buildIngressPolicy(workloads.host.labels, [
      {
        port: workloads.host.apiPort,
        from: routes.isPublic ? [cloudflaredPeer, boxxyServerPeer] : [boxxyServerPeer],
      },
      ...(routes.isTailnetRouted
        ? [{ port: workloads.host.apiPort, from: [nixieTraefikPeer] }]
        : []),
    ]),

    // no pod calls the backup
    [workloads.backup.name]: buildIngressPolicy(workloads.backup.labels, []),
  };
}

interface Admission {
  readonly port: number;
  readonly from: NetworkPolicyPeer[];
}

function buildIngressPolicy(
  labels: Readonly<Record<string, string>>,
  admissions: readonly Admission[],
): NetworkPolicySpec {
  return {
    podSelector: { matchLabels: labels },
    policyTypes: ['Ingress'],
    ingress: admissions.map((admission) => ({
      from: admission.from,
      ports: [{ protocol: 'TCP', port: admission.port }],
    })),
  };
}

interface Labelled {
  readonly labels: Readonly<Record<string, string>>;
}

function toPeer(workload: Labelled): NetworkPolicyPeer {
  return { podSelector: { matchLabels: workload.labels } };
}
