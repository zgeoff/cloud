import { expect, test } from 'bun:test';
import { buildStickybeakNetworkPolicySpec } from './build-stickybeak-network-policy-spec.ts';

test("it admits only nixie's Traefik to the API's port and only the shared tunnel's cloudflared to the webhook's port", () => {
  expect(buildStickybeakNetworkPolicySpec()).toStrictEqual({
    podSelector: { matchLabels: { app: 'stickybeak' } },
    policyTypes: ['Ingress'],
    ingress: [
      {
        from: [
          {
            namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'nixie-ingress' } },
            podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
          },
        ],
        ports: [{ protocol: 'TCP', port: 8417 }],
      },
      {
        from: [
          {
            namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'ingress' } },
            podSelector: { matchLabels: { app: 'cloudflared' } },
          },
        ],
        ports: [{ protocol: 'TCP', port: 8418 }],
      },
    ],
  });
});
