import { expect, test } from 'bun:test';
import { buildGrafanaMCPServiceSpec } from './build-grafana-mcp-service-spec.ts';

test("it pins the ClusterIP to 10.43.0.82 and serves the server's port alone, with no node port and no health port", () => {
  expect(buildGrafanaMCPServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    clusterIP: '10.43.0.82',
    selector: { app: 'grafana-mcp' },
    ports: [{ name: 'mcp', port: 8000, targetPort: 'mcp' }],
  });
});
