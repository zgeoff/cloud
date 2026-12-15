import type { Exposure } from './exposure-schema.ts';
import type { Topology } from './topology-schema.ts';

const constantPorts = [
  {
    entry: 'tailscale',
    constant: 'tailnet.directPort',
    read: (topology: Topology) => topology.tailnet.directPort,
  },
  {
    entry: 'atc-daemon',
    constant: 'atc.daemonPort',
    read: (topology: Topology) => topology.atc.daemonPort,
  },
  {
    entry: 'git-mirror',
    constant: 'gitMirror.port',
    read: (topology: Topology) => topology.gitMirror.port,
  },
  { entry: 'k3s-api', constant: 'k3s.apiPort', read: (topology: Topology) => topology.k3s.apiPort },
  {
    entry: 'boxxy-server',
    constant: 'boxxy.serverNodePort',
    read: (topology: Topology) => topology.boxxy.serverNodePort,
  },
  {
    entry: 'grafana',
    constant: 'k3s.grafanaNodePort',
    read: (topology: Topology) => topology.k3s.grafanaNodePort,
  },
] as const;

export function requireExposureMatchesTopology(exposure: Exposure, topology: Topology): void {
  const mismatches = constantPorts.flatMap((pair) => {
    const entry = exposure.entries.find((candidate) => candidate.name === pair.entry);

    const port =
      entry?.kind === 'host-port' || entry?.kind === 'imp-host-port' ? entry.port : undefined;

    const expected = pair.read(topology);

    return port === expected
      ? []
      : [
          `exposure entry ${pair.entry} has port ${String(port)}, but ${pair.constant} is ${expected}`,
        ];
  });

  const gitMirror = exposure.entries.find((candidate) => candidate.name === 'git-mirror');

  if (gitMirror?.kind === 'imp-host-port' && gitMirror.address !== topology.gitMirror.address) {
    mismatches.push(
      `exposure entry git-mirror has address ${gitMirror.address}, but gitMirror.address is ${topology.gitMirror.address}`,
    );
  }

  if (mismatches.length > 0) {
    throw new Error(mismatches.join('\n'));
  }
}
