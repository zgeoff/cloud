import { expect, test } from 'bun:test';
import { topologySchema } from './topology-schema.ts';

test('it accepts a complete topology as given', () => {
  const payload = {
    host: {
      publicIPv4: '51.161.199.147',
      publicIPv6: '2402:1f00:8201:293::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    vm: {
      id: '0f289413-258f-4115-ac81-252000998fe0',
      publicIPv4: '104.250.100.18',
      publicIPv6: '2401:a4a0:4:17f::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    tailnet: {
      cidr: '100.64.0.0/10',
      cidrIPv6: 'fd7a:115c:a1e0::/48',
      directPort: 41_641,
      tags: {
        cloud: 'tag:cloud',
        boxxyDeploy: 'tag:boxxy-deploy',
        cloudDeploy: 'tag:cloud-deploy',
        cloudHome: 'tag:cloud-home',
        cloudHostSwitch: 'tag:cloud-host-switch',
        imp: 'tag:imp',
      },
      nodes: {
        geoffcloud: { address: '100.69.47.33' },
        geoffcloudHome: { address: '100.77.108.100', sshPort: 22, impdPort: 7071 },
        homePC: { address: '100.67.122.120' },
        imp: { hostname: 'imp-geoffcloud', address: '100.75.9.119' },
      },
    },
    k3s: {
      podCIDR: '10.42.0.0/16',
      serviceCIDR: '10.43.0.0/16',
      nodePodCIDR: '10.42.0.0/24',
      apiPort: 6443,
      grafanaNodePort: 30_300,
    },
    podman: { bridge: 'podman0', bridgeAddress: '10.88.0.1', subnet: '10.88.0.0/16' },
    atc: { daemonPort: 8415, gatewayPort: 8414 },
    imp: { domain: 'impz.geoff.cloud', apiHost: 'dash.impz.geoff.cloud', apiPort: 7070 },
    onePasswordConnect: { clusterIP: '10.43.82.198', port: 8000 },
    pepysIngest: { clusterIP: '10.43.82.200', port: 8080 },
    boxxy: {
      impClusterIP: '10.43.0.80',
      serverPort: 8090,
      doorPort: 8092,
      serverNodePort: 30_090,
      brokerHost: 'boxxy.imp.internal',
      skillsRoot: '/var/lib/boxxy-skills',
    },
    stickybeak: {
      clusterIP: '10.43.0.81',
      apiPort: 8417,
      brokerHost: 'stickybeak.imp.internal',
    },
    grafanaMCP: { clusterIP: '10.43.0.82', port: 8000 },
    grafanaMCPAgents: { clusterIP: '10.43.0.83', port: 8000, homeServerRelayPort: 18_090 },
    gitMirror: {
      socket: '/run/git-mirror/rpc.sock',
      address: '169.254.77.1',
      port: 9418,
      directory: '/var/lib/git-mirror',
    },
    homeCopy: { datasets: ['host-secrets'], pools: ['bulk'] },
    homeJournalIP: '10.43.0.84',
    nodeExporter: { homePort: 9100, textfileDir: '/var/lib/node-exporter/textfile' },
  };

  expect(topologySchema.safeParse(payload).data).toStrictEqual(payload);
});

test('it rejects a key that the schema does not name', () => {
  const result = topologySchema.safeParse({
    host: {
      publicIPv4: '51.161.199.147',
      publicIPv6: '2402:1f00:8201:293::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    vm: {
      id: '0f289413-258f-4115-ac81-252000998fe0',
      publicIPv4: '104.250.100.18',
      publicIPv6: '2401:a4a0:4:17f::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    tailnet: {
      cidr: '100.64.0.0/10',
      cidrIPv6: 'fd7a:115c:a1e0::/48',
      directPort: 41_641,
      tags: {
        cloud: 'tag:cloud',
        boxxyDeploy: 'tag:boxxy-deploy',
        cloudDeploy: 'tag:cloud-deploy',
        cloudHome: 'tag:cloud-home',
        cloudHostSwitch: 'tag:cloud-host-switch',
        imp: 'tag:imp',
      },
      nodes: {
        geoffcloud: { address: '100.69.47.33' },
        geoffcloudHome: { address: '100.77.108.100', sshPort: 22, impdPort: 7071 },
        homePC: { address: '100.67.122.120' },
        imp: { hostname: 'imp-geoffcloud', address: '100.75.9.119' },
      },
    },
    k3s: {
      podCIDR: '10.42.0.0/16',
      serviceCIDR: '10.43.0.0/16',
      nodePodCIDR: '10.42.0.0/24',
      apiPort: 6443,
      grafanaNodePort: 30_300,
    },
    podman: { bridge: 'podman0', bridgeAddress: '10.88.0.1', subnet: '10.88.0.0/16' },
    atc: { daemonPort: 8415, gatewayPort: 8414, gatwayPort: 8414 },
    imp: { domain: 'impz.geoff.cloud', apiHost: 'dash.impz.geoff.cloud', apiPort: 7070 },
    onePasswordConnect: { clusterIP: '10.43.82.198', port: 8000 },
    pepysIngest: { clusterIP: '10.43.82.200', port: 8080 },
    boxxy: {
      impClusterIP: '10.43.0.80',
      serverPort: 8090,
      doorPort: 8092,
      serverNodePort: 30_090,
      brokerHost: 'boxxy.imp.internal',
      skillsRoot: '/var/lib/boxxy-skills',
    },
    stickybeak: {
      clusterIP: '10.43.0.81',
      apiPort: 8417,
      brokerHost: 'stickybeak.imp.internal',
    },
    grafanaMCP: { clusterIP: '10.43.0.82', port: 8000 },
    grafanaMCPAgents: { clusterIP: '10.43.0.83', port: 8000, homeServerRelayPort: 18_090 },
    gitMirror: {
      socket: '/run/git-mirror/rpc.sock',
      address: '169.254.77.1',
      port: 9418,
      directory: '/var/lib/git-mirror',
    },
    homeCopy: { datasets: ['host-secrets'], pools: ['bulk'] },
    homeJournalIP: '10.43.0.84',
    nodeExporter: { homePort: 9100, textfileDir: '/var/lib/node-exporter/textfile' },
  });

  expect(result.error?.issues).toPartiallyContain({ code: 'unrecognized_keys', path: ['atc'] });
});

test('it rejects a port outside 1 to 65535', () => {
  const result = topologySchema.safeParse({
    host: {
      publicIPv4: '51.161.199.147',
      publicIPv6: '2402:1f00:8201:293::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    vm: {
      id: '0f289413-258f-4115-ac81-252000998fe0',
      publicIPv4: '104.250.100.18',
      publicIPv6: '2401:a4a0:4:17f::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    tailnet: {
      cidr: '100.64.0.0/10',
      cidrIPv6: 'fd7a:115c:a1e0::/48',
      directPort: 41_641,
      tags: {
        cloud: 'tag:cloud',
        boxxyDeploy: 'tag:boxxy-deploy',
        cloudDeploy: 'tag:cloud-deploy',
        cloudHome: 'tag:cloud-home',
        cloudHostSwitch: 'tag:cloud-host-switch',
        imp: 'tag:imp',
      },
      nodes: {
        geoffcloud: { address: '100.69.47.33' },
        geoffcloudHome: { address: '100.77.108.100', sshPort: 22, impdPort: 7071 },
        homePC: { address: '100.67.122.120' },
        imp: { hostname: 'imp-geoffcloud', address: '100.75.9.119' },
      },
    },
    k3s: {
      podCIDR: '10.42.0.0/16',
      serviceCIDR: '10.43.0.0/16',
      nodePodCIDR: '10.42.0.0/24',
      apiPort: 6443,
      grafanaNodePort: 30_300,
    },
    podman: { bridge: 'podman0', bridgeAddress: '10.88.0.1', subnet: '10.88.0.0/16' },
    atc: { daemonPort: 8415, gatewayPort: 8414 },
    imp: { domain: 'impz.geoff.cloud', apiHost: 'dash.impz.geoff.cloud', apiPort: 70_700 },
    onePasswordConnect: { clusterIP: '10.43.82.198', port: 8000 },
    pepysIngest: { clusterIP: '10.43.82.200', port: 8080 },
    boxxy: {
      impClusterIP: '10.43.0.80',
      serverPort: 8090,
      doorPort: 8092,
      serverNodePort: 30_090,
      brokerHost: 'boxxy.imp.internal',
      skillsRoot: '/var/lib/boxxy-skills',
    },
    stickybeak: {
      clusterIP: '10.43.0.81',
      apiPort: 8417,
      brokerHost: 'stickybeak.imp.internal',
    },
    grafanaMCP: { clusterIP: '10.43.0.82', port: 8000 },
    grafanaMCPAgents: { clusterIP: '10.43.0.83', port: 8000, homeServerRelayPort: 18_090 },
    gitMirror: {
      socket: '/run/git-mirror/rpc.sock',
      address: '169.254.77.1',
      port: 9418,
      directory: '/var/lib/git-mirror',
    },
    homeCopy: { datasets: ['host-secrets'], pools: ['bulk'] },
    homeJournalIP: '10.43.0.84',
    nodeExporter: { homePort: 9100, textfileDir: '/var/lib/node-exporter/textfile' },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['imp', 'apiPort'] });
});

test('it rejects a tag without the tag: prefix', () => {
  const result = topologySchema.safeParse({
    host: {
      publicIPv4: '51.161.199.147',
      publicIPv6: '2402:1f00:8201:293::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    vm: {
      id: '0f289413-258f-4115-ac81-252000998fe0',
      publicIPv4: '104.250.100.18',
      publicIPv6: '2401:a4a0:4:17f::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    tailnet: {
      cidr: '100.64.0.0/10',
      cidrIPv6: 'fd7a:115c:a1e0::/48',
      directPort: 41_641,
      tags: {
        cloud: 'cloud',
        boxxyDeploy: 'tag:boxxy-deploy',
        cloudDeploy: 'tag:cloud-deploy',
        cloudHome: 'tag:cloud-home',
        cloudHostSwitch: 'tag:cloud-host-switch',
        imp: 'tag:imp',
      },
      nodes: {
        geoffcloud: { address: '100.69.47.33' },
        geoffcloudHome: { address: '100.77.108.100', sshPort: 22, impdPort: 7071 },
        homePC: { address: '100.67.122.120' },
        imp: { hostname: 'imp-geoffcloud', address: '100.75.9.119' },
      },
    },
    k3s: {
      podCIDR: '10.42.0.0/16',
      serviceCIDR: '10.43.0.0/16',
      nodePodCIDR: '10.42.0.0/24',
      apiPort: 6443,
      grafanaNodePort: 30_300,
    },
    podman: { bridge: 'podman0', bridgeAddress: '10.88.0.1', subnet: '10.88.0.0/16' },
    atc: { daemonPort: 8415, gatewayPort: 8414 },
    imp: { domain: 'impz.geoff.cloud', apiHost: 'dash.impz.geoff.cloud', apiPort: 7070 },
    onePasswordConnect: { clusterIP: '10.43.82.198', port: 8000 },
    pepysIngest: { clusterIP: '10.43.82.200', port: 8080 },
    boxxy: {
      impClusterIP: '10.43.0.80',
      serverPort: 8090,
      doorPort: 8092,
      serverNodePort: 30_090,
      brokerHost: 'boxxy.imp.internal',
      skillsRoot: '/var/lib/boxxy-skills',
    },
    stickybeak: {
      clusterIP: '10.43.0.81',
      apiPort: 8417,
      brokerHost: 'stickybeak.imp.internal',
    },
    grafanaMCP: { clusterIP: '10.43.0.82', port: 8000 },
    grafanaMCPAgents: { clusterIP: '10.43.0.83', port: 8000, homeServerRelayPort: 18_090 },
    gitMirror: {
      socket: '/run/git-mirror/rpc.sock',
      address: '169.254.77.1',
      port: 9418,
      directory: '/var/lib/git-mirror',
    },
    homeCopy: { datasets: ['host-secrets'], pools: ['bulk'] },
    homeJournalIP: '10.43.0.84',
    nodeExporter: { homePort: 9100, textfileDir: '/var/lib/node-exporter/textfile' },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['tailnet', 'tags', 'cloud'] });
});

test('it rejects a CIDR without its prefix length', () => {
  const result = topologySchema.safeParse({
    host: {
      publicIPv4: '51.161.199.147',
      publicIPv6: '2402:1f00:8201:293::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    vm: {
      id: '0f289413-258f-4115-ac81-252000998fe0',
      publicIPv4: '104.250.100.18',
      publicIPv6: '2401:a4a0:4:17f::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    tailnet: {
      cidr: '100.64.0.0/10',
      cidrIPv6: 'fd7a:115c:a1e0::/48',
      directPort: 41_641,
      tags: {
        cloud: 'tag:cloud',
        boxxyDeploy: 'tag:boxxy-deploy',
        cloudDeploy: 'tag:cloud-deploy',
        cloudHome: 'tag:cloud-home',
        cloudHostSwitch: 'tag:cloud-host-switch',
        imp: 'tag:imp',
      },
      nodes: {
        geoffcloud: { address: '100.69.47.33' },
        geoffcloudHome: { address: '100.77.108.100', sshPort: 22, impdPort: 7071 },
        homePC: { address: '100.67.122.120' },
        imp: { hostname: 'imp-geoffcloud', address: '100.75.9.119' },
      },
    },
    k3s: {
      podCIDR: '10.42.0.0',
      serviceCIDR: '10.43.0.0/16',
      nodePodCIDR: '10.42.0.0/24',
      apiPort: 6443,
      grafanaNodePort: 30_300,
    },
    podman: { bridge: 'podman0', bridgeAddress: '10.88.0.1', subnet: '10.88.0.0/16' },
    atc: { daemonPort: 8415, gatewayPort: 8414 },
    imp: { domain: 'impz.geoff.cloud', apiHost: 'dash.impz.geoff.cloud', apiPort: 7070 },
    onePasswordConnect: { clusterIP: '10.43.82.198', port: 8000 },
    pepysIngest: { clusterIP: '10.43.82.200', port: 8080 },
    boxxy: {
      impClusterIP: '10.43.0.80',
      serverPort: 8090,
      doorPort: 8092,
      serverNodePort: 30_090,
      brokerHost: 'boxxy.imp.internal',
      skillsRoot: '/var/lib/boxxy-skills',
    },
    stickybeak: {
      clusterIP: '10.43.0.81',
      apiPort: 8417,
      brokerHost: 'stickybeak.imp.internal',
    },
    grafanaMCP: { clusterIP: '10.43.0.82', port: 8000 },
    grafanaMCPAgents: { clusterIP: '10.43.0.83', port: 8000, homeServerRelayPort: 18_090 },
    gitMirror: {
      socket: '/run/git-mirror/rpc.sock',
      address: '169.254.77.1',
      port: 9418,
      directory: '/var/lib/git-mirror',
    },
    homeCopy: { datasets: ['host-secrets'], pools: ['bulk'] },
    homeJournalIP: '10.43.0.84',
    nodeExporter: { homePort: 9100, textfileDir: '/var/lib/node-exporter/textfile' },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['k3s', 'podCIDR'] });
});

test("it rejects an IPv4 range as the tailnet's IPv6 range", () => {
  const result = topologySchema.safeParse({
    host: {
      publicIPv4: '51.161.199.147',
      publicIPv6: '2402:1f00:8201:293::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    vm: {
      id: '0f289413-258f-4115-ac81-252000998fe0',
      publicIPv4: '104.250.100.18',
      publicIPv6: '2401:a4a0:4:17f::1',
      publicIPv4PrefixLength: 24,
      publicIPv6PrefixLength: 64,
    },
    tailnet: {
      cidr: '100.64.0.0/10',
      cidrIPv6: '100.64.0.0/10',
      directPort: 41_641,
      tags: {
        cloud: 'tag:cloud',
        boxxyDeploy: 'tag:boxxy-deploy',
        cloudDeploy: 'tag:cloud-deploy',
        cloudHome: 'tag:cloud-home',
        cloudHostSwitch: 'tag:cloud-host-switch',
        imp: 'tag:imp',
      },
      nodes: {
        geoffcloud: { address: '100.69.47.33' },
        geoffcloudHome: { address: '100.77.108.100', sshPort: 22, impdPort: 7071 },
        homePC: { address: '100.67.122.120' },
        imp: { hostname: 'imp-geoffcloud', address: '100.75.9.119' },
      },
    },
    k3s: {
      podCIDR: '10.42.0.0/16',
      serviceCIDR: '10.43.0.0/16',
      nodePodCIDR: '10.42.0.0/24',
      apiPort: 6443,
      grafanaNodePort: 30_300,
    },
    podman: { bridge: 'podman0', bridgeAddress: '10.88.0.1', subnet: '10.88.0.0/16' },
    atc: { daemonPort: 8415, gatewayPort: 8414 },
    imp: { domain: 'impz.geoff.cloud', apiHost: 'dash.impz.geoff.cloud', apiPort: 7070 },
    onePasswordConnect: { clusterIP: '10.43.82.198', port: 8000 },
    pepysIngest: { clusterIP: '10.43.82.200', port: 8080 },
    boxxy: {
      impClusterIP: '10.43.0.80',
      serverPort: 8090,
      doorPort: 8092,
      serverNodePort: 30_090,
      brokerHost: 'boxxy.imp.internal',
      skillsRoot: '/var/lib/boxxy-skills',
    },
    stickybeak: {
      clusterIP: '10.43.0.81',
      apiPort: 8417,
      brokerHost: 'stickybeak.imp.internal',
    },
    grafanaMCP: { clusterIP: '10.43.0.82', port: 8000 },
    grafanaMCPAgents: { clusterIP: '10.43.0.83', port: 8000, homeServerRelayPort: 18_090 },
    gitMirror: {
      socket: '/run/git-mirror/rpc.sock',
      address: '169.254.77.1',
      port: 9418,
      directory: '/var/lib/git-mirror',
    },
    homeCopy: { datasets: ['host-secrets'], pools: ['bulk'] },
    homeJournalIP: '10.43.0.84',
    nodeExporter: { homePort: 9100, textfileDir: '/var/lib/node-exporter/textfile' },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['tailnet', 'cidrIPv6'] });
});
