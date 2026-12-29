import { expect, test } from 'bun:test';
import { buildGrafanaMCPAgentsServiceSpec } from './build-grafana-mcp-agents-service-spec.ts';

test("it pins the ClusterIP to 10.43.0.83 and serves the server's port alone, with no node port and no health port", () => {
  expect(buildGrafanaMCPAgentsServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    clusterIP: '10.43.0.83',
    selector: { app: 'grafana-mcp-agents' },
    ports: [{ name: 'mcp', port: 8000, targetPort: 'mcp' }],
  });
});
