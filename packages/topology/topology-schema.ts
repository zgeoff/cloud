import { z } from 'zod';

const portSchema = z.int().min(1).max(65_535);

// the public addresses of geoffcloud, the OVH server
const hostSchema = z.strictObject({
  publicIPv4: z.ipv4(),
  publicIPv6: z.ipv6(),
  publicIPv4PrefixLength: z.int().min(0).max(32),
  publicIPv6PrefixLength: z.int().min(0).max(128),
});

// the Onidel VM, which stays until its plan is cancelled
const vmSchema = hostSchema.extend({ id: z.uuid() });

// a Tailscale ACL tag, as the policy file and `tailscale up --advertise-tags` name it
const tagSchema = z.string().regex(/^tag:[a-z][\da-z-]*$/u);

const tagsSchema = z.strictObject({
  boxxyDeploy: tagSchema,
  cloud: tagSchema,
  cloudDeploy: tagSchema,
  cloudHome: tagSchema,
  cloudHostSwitch: tagSchema,
  imp: tagSchema,
});

const nodeSchema = z.strictObject({ address: z.ipv4() });

const nodesSchema = z.strictObject({
  geoffcloud: nodeSchema,
  geoffcloudHome: nodeSchema.extend({ sshPort: portSchema, impdPort: portSchema }),
  homePC: nodeSchema,
  imp: z.strictObject({ hostname: z.hostname(), address: z.ipv4() }),
});

// directPort is WireGuard's UDP port for direct connections, open on the host and the edge
const tailnetSchema = z.strictObject({
  cidr: z.cidrv4(),
  cidrIPv6: z.cidrv6(),
  directPort: portSchema,
  tags: tagsSchema,
  nodes: nodesSchema,
});

// k3s's default ranges (the host passes no --cluster-cidr or --service-cidr), the one node's pod
// subnet that flannel leases from podCIDR, its API port, and Grafana's NodePort
const k3sSchema = z.strictObject({
  podCIDR: z.cidrv4(),
  serviceCIDR: z.cidrv4(),
  nodePodCIDR: z.cidrv4(),
  apiPort: portSchema,
  grafanaNodePort: portSchema,
});

const nameListSchema = z.array(z.string().min(1)).min(1);

// Each object is strict, so a misspelt or stale key fails the parse instead of reading as unset.
export const topologySchema = z.strictObject({
  host: hostSchema,
  vm: vmSchema,
  tailnet: tailnetSchema,
  k3s: k3sSchema,

  // Podman's default network on the host, where imp-host runs
  podman: z.strictObject({
    bridge: z.string().min(1),
    bridgeAddress: z.ipv4(),
    subnet: z.cidrv4(),
  }),
  atc: z.strictObject({ daemonPort: portSchema, gatewayPort: portSchema }),

  // impd's tailnet HTTPS domain, and its API port on loopback and between impd nodes
  imp: z.strictObject({ domain: z.hostname(), apiHost: z.hostname(), apiPort: portSchema }),

  // the Connect Service's pinned ClusterIP and port, which the host's relay dials
  onePasswordConnect: z.strictObject({ clusterIP: z.ipv4(), port: portSchema }),

  // pepys ingest's pinned ClusterIP and port, which the host's telemetry relay dials
  pepysIngest: z.strictObject({ clusterIP: z.ipv4(), port: portSchema }),

  // the imp relay's pinned ClusterIP; the server's /rpc port, door port and tailnet NodePort; the
  // made-up host name boxxy has among the broker's .imp.internal hosts; and the atc daemon host's
  // folder of skills sources, one per commit
  boxxy: z.strictObject({
    impClusterIP: z.ipv4(),
    serverPort: portSchema,
    doorPort: portSchema,
    serverNodePort: portSchema,
    brokerHost: z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u),
    skillsRoot: z.string().startsWith('/'),
  }),

  // stickybeak's pinned ClusterIP and API port, which the host's relay dials, and the made-up host
  // name it has among the broker's .imp.internal hosts
  stickybeak: z.strictObject({
    clusterIP: z.ipv4(),
    apiPort: portSchema,
    brokerHost: z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u),
  }),

  // the pinned ClusterIP and port of Grafana's MCP server, which the host's relay for home-pc dials
  grafanaMCP: z.strictObject({ clusterIP: z.ipv4(), port: portSchema }),

  // the pinned ClusterIP and port of the Grafana MCP server for boxxy's bug builds, and the port of
  // the relay on the home server's Podman bridge that impd's broker dials. The exposure registry
  // describes geoffcloud alone, so the home server's port is here
  grafanaMCPAgents: z.strictObject({
    clusterIP: z.ipv4(),
    port: portSchema,
    homeServerRelayPort: portSchema,
  }),

  // the git mirror service (docs/architecture/compute/git-clone-sources.md): its oRPC socket, the /32 on
  // imp-host's loopback and the port where git daemon serves imps, and the mountpoint of the
  // dataset that holds the mirrors
  gitMirror: z.strictObject({
    socket: z.string().startsWith('/'),
    address: z.ipv4(),
    port: portSchema,
    directory: z.string().startsWith('/'),
  }),

  // the children of geoffcloud's tank/cloud that the nightly copy sends to the home server, and the
  // home server's pools whose health it reports
  homeCopy: z.strictObject({ datasets: nameListSchema, pools: nameListSchema }),
  homeJournalIP: z.ipv4(),
  nodeExporter: z.strictObject({ homePort: portSchema, textfileDir: z.string().startsWith('/') }),
});

export type Topology = z.infer<typeof topologySchema>;
