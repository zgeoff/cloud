import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { boxxyDoorPort, boxxyLabels, boxxyPort } from './build-boxxy-spec.ts';
import { cloudflaredPeer } from './build-pepys-network-policy-specs.ts';

// one peer with both selectors: as two peers, they would admit every pod of the namespace; nixie's
// Traefik chart sets the label
const nixieTraefikPeer: input.networking.v1.NetworkPolicyPeer = {
  namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'nixie-ingress' } },
  podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
};

// The NodePort's callers, hq's deploy runner among them, by their tailnet addresses: netfilter runs
// FORWARD, where kube-router filters, before the masquerade in POSTROUTING.
const tailnetPeer: input.networking.v1.NetworkPolicyPeer = {
  ipBlock: { cidr: topology.tailnet.cidr },
};

export function buildBoxxyNetworkPolicySpec(
  hasPublicDoor = false,
): input.networking.v1.NetworkPolicySpec {
  return {
    podSelector: { matchLabels: boxxyLabels },

    // egress keeps the namespace's deny of the tailnet: the server reaches GitHub, Anthropic and
    // OpenAI on the internet
    policyTypes: ['Ingress'],

    // nixie's Traefik carries the tailnet route, and k3s binds the NodePort to the tailnet range
    // only; a port-forward connects on the pod's loopback, which no policy filters. The host's imp
    // relay needs no peer: kube-router admits the node's own addresses before any policy.
    ingress: [
      { from: [nixieTraefikPeer, tailnetPeer], ports: [{ protocol: 'TCP', port: boxxyPort }] },

      // the shared tunnel's connector carries the public door, and reaches no other port
      ...(hasPublicDoor
        ? [{ from: [cloudflaredPeer], ports: [{ protocol: 'TCP', port: boxxyDoorPort }] }]
        : []),
    ],
  };
}
