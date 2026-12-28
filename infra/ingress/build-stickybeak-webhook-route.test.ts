import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildStickybeakWebhookRoute } from './build-stickybeak-webhook-route.ts';

test("it routes only the webhook path of the registry's hostname to the listener it is given", () => {
  const service = output('http://stickybeak-webhook.stickybeak.svc.cluster.local:8418');

  expect(buildStickybeakWebhookRoute(service)).toStrictEqual({
    hostname: 'stickybeak-webhook.geoff.cloud',
    service,
    path: '^/webhook$',
  });
});

test('it builds a path rule that matches /webhook and no other path', () => {
  const route = buildStickybeakWebhookRoute(output('http://listener.test:8418'));

  const pattern = new RegExp(route.path ?? '', 'u');

  expect(
    ['/webhook', '/webhook/', '/webhooks', '/x/webhook', '/health', '/rpc/x', '/'].filter((path) =>
      pattern.test(path),
    ),
  ).toStrictEqual(['/webhook']);
});
