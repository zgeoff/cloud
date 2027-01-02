import { expect, test } from 'bun:test';
import { requireExposureMatchesTopology } from './require-exposure-matches-topology.ts';

test('it accepts registry ports that equal their constants', () => {
  expect(() => {
    requireExposureMatchesTopology(
      {
        entries: [
          {
            name: 'tailscale',
            kind: 'host-port',
            protocol: 'udp',
            port: 41_641,
            scope: 'public',
            edge: 'Tailscale direct connections',
            reason: 'direct connections',
          },
          {
            name: 'atc-daemon',
            kind: 'host-port',
            protocol: 'tcp',
            port: 8415,
            scope: 'host',
            interface: 'cni0',
            admission: true,
            reason: 'the gateway',
          },
          {
            name: 'k3s-api',
            kind: 'host-port',
            protocol: 'tcp',
            port: 6443,
            scope: 'tailnet',
            reason: 'the cluster API',
          },
          {
            name: 'boxxy-server',
            kind: 'host-port',
            protocol: 'tcp',
            port: 30_090,
            scope: 'tailnet',
            reason: 'the boxxy server',
          },
          {
            name: 'grafana',
            kind: 'host-port',
            protocol: 'tcp',
            port: 30_300,
            scope: 'tailnet',
            reason: 'grafana',
          },
          {
            name: 'git-mirror',
            kind: 'imp-host-port',
            port: 9418,
            address: '169.254.77.1',
            scope: 'imps',
            reason: 'the mirror',
          },
        ],
      },
      {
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
      },
    );
  }).not.toThrow();
});

test('it names a git-mirror entry whose address differs from its constant', () => {
  expect(() => {
    requireExposureMatchesTopology(
      {
        entries: [
          {
            name: 'tailscale',
            kind: 'host-port',
            protocol: 'udp',
            port: 41_641,
            scope: 'public',
            edge: 'Tailscale direct connections',
            reason: 'direct connections',
          },
          {
            name: 'atc-daemon',
            kind: 'host-port',
            protocol: 'tcp',
            port: 8415,
            scope: 'host',
            interface: 'cni0',
            admission: true,
            reason: 'the gateway',
          },
          {
            name: 'k3s-api',
            kind: 'host-port',
            protocol: 'tcp',
            port: 6443,
            scope: 'tailnet',
            reason: 'the cluster API',
          },
          {
            name: 'boxxy-server',
            kind: 'host-port',
            protocol: 'tcp',
            port: 30_090,
            scope: 'tailnet',
            reason: 'the boxxy server',
          },
          {
            name: 'grafana',
            kind: 'host-port',
            protocol: 'tcp',
            port: 30_300,
            scope: 'tailnet',
            reason: 'grafana',
          },
          {
            name: 'git-mirror',
            kind: 'imp-host-port',
            port: 9418,
            address: '169.254.77.2',
            scope: 'imps',
            reason: 'the mirror',
          },
        ],
      },
      {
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
      },
    );
  }).toThrowWithMessage(
    Error,
    'exposure entry git-mirror has address 169.254.77.2, but gitMirror.address is 169.254.77.1',
  );
});

test('it names every registry port that differs from its constant, and a missing entry', () => {
  expect(() => {
    requireExposureMatchesTopology(
      {
        entries: [
          {
            name: 'tailscale',
            kind: 'host-port',
            protocol: 'udp',
            port: 41_642,
            scope: 'public',
            edge: 'Tailscale direct connections',
            reason: 'direct connections',
          },
          {
            name: 'atc-daemon',
            kind: 'host-port',
            protocol: 'tcp',
            port: 8415,
            scope: 'host',
            interface: 'cni0',
            admission: true,
            reason: 'the gateway',
          },
          {
            name: 'k3s-api',
            kind: 'host-port',
            protocol: 'tcp',
            port: 6444,
            scope: 'tailnet',
            reason: 'the cluster API',
          },
        ],
      },
      {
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
      },
    );
  }).toThrowWithMessage(
    Error,
    'exposure entry tailscale has port 41642, but tailnet.directPort is 41641\n' +
      'exposure entry git-mirror has port undefined, but gitMirror.port is 9418\n' +
      'exposure entry k3s-api has port 6444, but k3s.apiPort is 6443\n' +
      'exposure entry boxxy-server has port undefined, but boxxy.serverNodePort is 30090\n' +
      'exposure entry grafana has port undefined, but k3s.grafanaNodePort is 30300',
  );
});
