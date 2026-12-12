import { expect, test } from 'bun:test';
import { buildBoxxyServiceSpec } from './build-boxxy-service-spec.ts';

test("it serves the server's one port to the server's pod, and on the host's NodePort", () => {
  expect(buildBoxxyServiceSpec()).toStrictEqual({
    type: 'NodePort',
    selector: { app: 'boxxy-server' },
    ports: [{ name: 'rpc', port: 8090, targetPort: 'rpc', nodePort: 30_090 }],
  });
});
