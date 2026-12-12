import { expect, test } from 'bun:test';
import { buildBoxxyNetworkPolicySpec } from './build-boxxy-network-policy-spec.ts';

test("it admits only nixie's Traefik and the tailnet's NodePort callers to the server's port, leaving egress to the namespace deny", () => {
  expect(buildBoxxyNetworkPolicySpec()).toStrictEqual({
    podSelector: { matchLabels: { app: 'boxxy-server' } },
    policyTypes: ['Ingress'],
    ingress: [
      {
        from: [
          {
            namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'nixie-ingress' } },
            podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
          },
          { ipBlock: { cidr: '100.64.0.0/10' } },
        ],
        ports: [{ protocol: 'TCP', port: 8090 }],
      },
    ],
  });
});
