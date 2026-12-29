import { expect, test } from 'bun:test';
import { buildGrafanaMCPAgentsNetworkPolicySpec } from './build-grafana-mcp-agents-network-policy-spec.ts';

test("it selects the pod of the bug builds' MCP server alone and admits no ingress, leaving egress to the namespace", () => {
  expect(buildGrafanaMCPAgentsNetworkPolicySpec()).toStrictEqual({
    podSelector: { matchLabels: { app: 'grafana-mcp-agents' } },
    policyTypes: ['Ingress'],
    ingress: [],
  });
});
