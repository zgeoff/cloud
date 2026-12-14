import { expect, test } from 'bun:test';
import { buildBoxxyDoorServiceSpec, buildBoxxyServiceSpec } from './build-boxxy-service-spec.ts';

test("it serves the server's one port to the server's pod, and on the host's NodePort", () => {
  expect(buildBoxxyServiceSpec()).toStrictEqual({
    type: 'NodePort',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'rpc', port: 8090, targetPort: 'rpc', nodePort: 30_090 }],
  });
});

test("it serves the door's port on a ClusterIP Service of its own, so no node port opens for it", () => {
  expect(buildBoxxyDoorServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'door', port: 8092, targetPort: 'door' }],
  });
});
