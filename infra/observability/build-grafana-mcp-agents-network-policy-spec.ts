import type { input } from '@pulumi/kubernetes/types';
import { grafanaMCPAgentsLabels } from './build-grafana-mcp-agents-spec.ts';

export function buildGrafanaMCPAgentsNetworkPolicySpec(): input.networking.v1.NetworkPolicySpec {
  return {
    podSelector: { matchLabels: grafanaMCPAgentsLabels },

    // egress keeps the namespace's deny of the tailnet, which leaves Grafana's Service open
    policyTypes: ['Ingress'],

    // No ingress refuses every pod. The host relay and the kubelet's probes still pass: kube-router
    // admits the node's own addresses before any policy.
    ingress: [],
  };
}
