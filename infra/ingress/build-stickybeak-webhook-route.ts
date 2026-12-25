import type { Output } from '@pulumi/pulumi';
import { exposure } from '@zgeoff/cloud-topology';
import type { TunnelRoute } from './build-tunnel-ingresses.ts';

// GitHub's deliveries to stickybeak, on the public name the exposure registry lists for them, given
// the in-cluster URL of the webhook's own listener
export function buildStickybeakWebhookRoute(service: Output<string>): TunnelRoute {
  const route = exposure.entries.find((entry) => entry.name === 'stickybeak-webhook');

  if (route?.kind !== 'tunnel-hostname') {
    throw new Error(
      'packages/topology/exposure.json needs the stickybeak-webhook tunnel-hostname entry',
    );
  }

  return {
    hostname: route.hostname,
    service,

    // no Access check: stickybeak checks each delivery's signature itself
    path: '^/webhook$',
  };
}
