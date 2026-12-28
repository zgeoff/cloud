import { expect, test } from 'bun:test';
import { buildGrafanaMCPNetworkPolicySpec } from './build-grafana-mcp-network-policy-spec.ts';

test("it selects the MCP server's pod alone and admits no ingress, leaving egress to the namespace", () => {
  expect(buildGrafanaMCPNetworkPolicySpec()).toStrictEqual({
    podSelector: { matchLabels: { app: 'grafana-mcp' } },
    policyTypes: ['Ingress'],
    ingress: [],
  });
});
