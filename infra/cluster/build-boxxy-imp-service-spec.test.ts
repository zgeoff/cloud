import { expect, test } from 'bun:test';
import { buildBoxxyImpServiceSpec } from './build-boxxy-imp-service-spec.ts';

test("it serves the server's rpc port to the server's pod on the imp relay's pinned ClusterIP", () => {
  expect(buildBoxxyImpServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    clusterIP: '10.43.0.80',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'rpc', port: 8090, targetPort: 'rpc' }],
  });
});
