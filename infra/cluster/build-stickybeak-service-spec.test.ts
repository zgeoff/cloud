import { expect, test } from 'bun:test';
import { buildStickybeakServiceSpec } from './build-stickybeak-service-spec.ts';

test("it serves the API's port alone on the pinned ClusterIP that the host's relay dials", () => {
  expect(buildStickybeakServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    clusterIP: '10.43.0.81',
    selector: { app: 'stickybeak' },
    ports: [{ name: 'api', port: 8417, targetPort: 'api' }],
  });
});
