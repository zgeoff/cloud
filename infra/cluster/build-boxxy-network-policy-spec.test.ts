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

test("it admits the shared tunnel's cloudflared to the door's port alone when the door is public", () => {
  expect(buildBoxxyNetworkPolicySpec(true)).toStrictEqual({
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
      {
        from: [
          {
            namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'ingress' } },
            podSelector: { matchLabels: { app: 'cloudflared' } },
          },
        ],
        ports: [{ protocol: 'TCP', port: 8092 }],
      },
    ],
  });
});
