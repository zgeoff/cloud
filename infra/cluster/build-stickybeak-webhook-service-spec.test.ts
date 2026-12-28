import { expect, test } from 'bun:test';
import { buildStickybeakWebhookServiceSpec } from './build-stickybeak-webhook-service-spec.ts';

test("it serves the webhook's port alone", () => {
  expect(buildStickybeakWebhookServiceSpec()).toStrictEqual({
    type: 'ClusterIP',
    selector: { app: 'stickybeak' },
    ports: [{ name: 'webhook', port: 8418, targetPort: 'webhook' }],
  });
});
