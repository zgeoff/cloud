import { expect, test } from 'bun:test';
import { buildBoxxyDoorServiceSpec } from './build-boxxy-door-service-spec.ts';

test("it serves the door's port on a ClusterIP Service of its own, so no node port opens for it", () => {
  expect(buildBoxxyDoorServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'door', port: 8092, targetPort: 'door' }],
  });
});
