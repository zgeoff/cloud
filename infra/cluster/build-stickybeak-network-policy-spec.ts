import type { input } from '@pulumi/kubernetes/types';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { cloudflaredPeer, nixieTraefikPeer } from './build-pepys-network-policy-specs.ts';
import { stickybeakLabels } from './build-stickybeak-spec.ts';

export function buildStickybeakNetworkPolicySpec(): input.networking.v1.NetworkPolicySpec {
  return {
    podSelector: { matchLabels: stickybeakLabels },

    // the namespace's deny and the pod's own allow hold its egress
    policyTypes: ['Ingress'],

    // nixie's Traefik carries the tailnet route to the API's port alone, and the shared tunnel's
    // connector the webhook's port alone. The host's relay, which carries the imps' calls to the
    // API, needs no peer: kube-router admits the node's own addresses before any policy.
    ingress: [
      { from: [nixieTraefikPeer], ports: [{ protocol: 'TCP', port: stickybeakNames.apiPort }] },
      { from: [cloudflaredPeer], ports: [{ protocol: 'TCP', port: stickybeakNames.webhookPort }] },
    ],
  };
}
