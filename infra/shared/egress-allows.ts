import { exposure, topology } from '@zgeoff/cloud-topology';
import type { ClusterNamespace } from './cluster-namespaces.ts';
import { getExposurePort } from './get-exposure-port.ts';
import { podLabels } from './pod-labels.ts';

interface EgressDestination {
  readonly address: string;
  readonly port: number;
}

export interface EgressAllow {
  readonly name: string;
  readonly namespace: ClusterNamespace;
  readonly podLabels: Readonly<Record<string, string>>;
  readonly destinations: readonly EgressDestination[];
}

const hostDaemon = {
  address: topology.tailnet.nodes.geoffcloud.address,
  port: topology.atc.daemonPort,
};

// impd's HTTPS API, on imp's own node
const impd = { address: topology.tailnet.nodes.imp.address, port: 443 };

// the model gateway's control relay on the host's tailnet address, which nixie's spending stop calls
const modelGatewayControl = {
  address: topology.tailnet.nodes.geoffcloud.address,
  port: getExposurePort(exposure, 'model-gateway-control-relay'),
};

const homePCDaemon = {
  address: topology.tailnet.nodes.homePC.address,
  port: topology.atc.daemonPort,
};

const homeServerDaemon = {
  address: topology.tailnet.nodes.geoffcloudHome.address,
  port: topology.atc.daemonPort,
};

// every other pod in a namespace with egress deny is refused the tailnet range and Podman's subnet
export const egressAllows = {
  atcGateway: {
    name: 'atc-gateway-egress',
    namespace: 'atc',
    podLabels: podLabels.atcGateway,
    destinations: [hostDaemon, homePCDaemon, homeServerDaemon],
  },
  atcDaemonProbe: {
    name: 'atc-daemon-probe-egress',
    namespace: 'observability',
    podLabels: podLabels.atcDaemonProbe,
    destinations: [hostDaemon, homePCDaemon, homeServerDaemon],
  },
  impHealthProbe: {
    name: 'imp-health-probe-egress',
    namespace: 'observability',
    podLabels: podLabels.impHealthProbe,
    destinations: [impd],
  },
  nixie: {
    name: 'nixie-egress',
    namespace: 'nixie',
    podLabels: podLabels.nixie,
    destinations: [impd, modelGatewayControl],
  },
  nixieSandboxImages: {
    name: 'nixie-sandbox-images-egress',
    namespace: 'nixie',
    podLabels: podLabels.nixieSandboxImages,
    destinations: [impd],
  },

  // the server's review imps, which it creates and drives through impd's API. impd serves every
  // preview's own name on the same address and port, so this admits the previews too.
  boxxy: {
    name: 'boxxy-egress',
    namespace: 'boxxy',
    podLabels: podLabels.boxxyServer,
    destinations: [impd],
  },

  // impd serves its API and every preview's own name on the one address and port, so this covers
  // stickybeak's health checks of a preview too
  stickybeak: {
    name: 'stickybeak-egress',
    namespace: 'stickybeak',
    podLabels: podLabels.stickybeak,
    destinations: [impd],
  },
} as const satisfies Record<string, EgressAllow>;
