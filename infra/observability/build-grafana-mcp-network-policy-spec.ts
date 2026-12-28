import type { input } from '@pulumi/kubernetes/types';
import { grafanaMCPLabels } from './build-grafana-mcp-spec.ts';

export function buildGrafanaMCPNetworkPolicySpec(): input.networking.v1.NetworkPolicySpec {
  return {
    podSelector: { matchLabels: grafanaMCPLabels },

    // egress keeps the namespace's deny of the tailnet, which leaves Grafana's Service open
    policyTypes: ['Ingress'],

    // No ingress refuses every pod, because the server asks for no token. The host relay and the
    // kubelet's probes still pass: kube-router admits the node's own addresses before any policy.
    ingress: [],
  };
}
