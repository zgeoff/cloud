import { expect, test } from 'bun:test';
import { topology } from '@zgeoff/cloud-topology';
import { buildNixieImpConfig } from './build-nixie-imp-config.ts';

test('it builds the imp section that nixie ran with from packages/topology', () => {
  expect(buildNixieImpConfig(topology)).toStrictEqual({
    url: 'https://dash.impz.geoff.cloud',
    host_addresses: [
      '51.161.199.147/24',
      '2402:1f00:8201:293::1/64',
      '104.250.100.18/24',
      '2401:a4a0:4:17f::1/64',
      '10.88.0.1/16',
      '100.69.47.33/32',
      '10.42.0.0/32',
      '10.42.0.1/24',
    ],
    egress_deny: ['10.42.0.0/16', '10.43.0.0/16', 'fd7a:115c:a1e0::/48'],
  });
});

test('it moves each address with the constant it comes from', () => {
  const moved = {
    ...topology,
    host: {
      publicIPv4: '192.0.2.9',
      publicIPv4PrefixLength: 26,
      publicIPv6: '2001:db8:1::9',
      publicIPv6PrefixLength: 60,
    },
    vm: {
      ...topology.vm,
      publicIPv4: '203.0.113.7',
      publicIPv4PrefixLength: 25,
      publicIPv6: '2001:db8::7',
      publicIPv6PrefixLength: 56,
    },
    tailnet: {
      ...topology.tailnet,
      cidrIPv6: '2001:db8:7::/48',
      nodes: {
        ...topology.tailnet.nodes,
        geoffcloud: { address: '100.100.1.2' },
      },
    },
    k3s: {
      ...topology.k3s,
      podCIDR: '10.52.0.0/16',
      serviceCIDR: '10.53.0.0/16',
      nodePodCIDR: '10.52.3.0/24',
    },
    podman: { bridge: 'podman1', bridgeAddress: '172.18.0.1', subnet: '172.18.0.0/16' },
    imp: { ...topology.imp, apiHost: 'dash.example.test' },
  };

  expect(buildNixieImpConfig(moved)).toStrictEqual({
    url: 'https://dash.example.test',
    host_addresses: [
      '192.0.2.9/26',
      '2001:db8:1::9/60',
      '203.0.113.7/25',
      '2001:db8::7/56',
      '172.18.0.1/16',
      '100.100.1.2/32',
      '10.52.3.0/32',
      '10.52.3.1/24',
    ],
    egress_deny: ['10.52.0.0/16', '10.53.0.0/16', '2001:db8:7::/48'],
  });
});

test("it denies the tailnet's IPv6 range, and gives nixie no host address inside it", () => {
  const config = buildNixieImpConfig({
    ...topology,
    tailnet: { ...topology.tailnet, cidrIPv6: 'fd7a:115c:a1e0:42::/64' },
  });

  expect(config.egress_deny.at(-1)).toBe('fd7a:115c:a1e0:42::/64');

  expect(config.host_addresses).toSatisfyAll(
    (address: string) => !address.startsWith('fd7a:115c:a1e0:'),
  );
});

test('it carries the first pod address into the next octet at a byte boundary', () => {
  const config = buildNixieImpConfig({
    ...topology,
    k3s: { ...topology.k3s, nodePodCIDR: '10.42.255.255/32' },
  });

  expect(config.host_addresses.slice(-2)).toStrictEqual(['10.42.255.255/32', '10.43.0.0/32']);
});
