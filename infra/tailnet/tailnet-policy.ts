import { exposure, topology } from '@zgeoff/cloud-topology';
import { geoffcloudNode } from '../shared/geoffcloud-node.ts';
import { getExposurePort } from '../shared/get-exposure-port.ts';

const tags = topology.tailnet.tags;
const impHostname = topology.tailnet.nodes.imp.hostname;

// home-pc is the WSL node (home-wsl), where atc's daemon listens on its tailnet address.
const homePC = {
  ip: topology.tailnet.nodes.homePC.address,
  daemonPort: topology.atc.daemonPort,
};

// A long-lived node, so its address is stable; a host alias names this one node, where tag:imp
// would also take in any later impd node.
const impNode = {
  ip: topology.tailnet.nodes.imp.address,
  httpsPort: 443,
};

const homeServerNode = {
  ip: topology.tailnet.nodes.geoffcloudHome.address,
  daemonPort: topology.atc.daemonPort,
  sshPort: topology.tailnet.nodes.geoffcloudHome.sshPort,
};

const homeImpdPort = `tcp:${topology.tailnet.nodes.geoffcloudHome.impdPort}`;
const k3sAPIPort = topology.k3s.apiPort;

// What ip '*' covers (TCP and UDP on every port, ICMP and ICMPv6), less TCP on k3s's API port: a
// grant only adds access, so the members' grant leaves the port out, and the grants that name it
// add it back for each source that needs it. 58 is ICMPv6, which the policy names by number only.
const allButK3sAPI = [
  `tcp:1-${k3sAPIPort - 1}`,
  `tcp:${k3sAPIPort + 1}-65535`,
  'udp:*',
  'icmp:*',
  '58:*',
];

const impAPIPort = `tcp:${topology.imp.apiPort}`;
const grafanaNodePort = `tcp:${topology.k3s.grafanaNodePort}`;
const boxxyServerNodePort = `tcp:${topology.boxxy.serverNodePort}`;
const telemetryRelayPort = `tcp:${getExposurePort(exposure, 'pepys-ingest-home-relay')}`;
const connectRelayPort = `tcp:${getExposurePort(exposure, 'onepassword-connect-home-relay')}`;
const stickybeakRelayPort = `tcp:${getExposurePort(exposure, 'stickybeak-home-relay')}`;
const grafanaRelayPort = `tcp:${getExposurePort(exposure, 'grafana-mcp-agents-home-relay')}`;
const sshPort = 'tcp:22';

export const tailnetPolicy = {
  hosts: {
    'home-pc': homePC.ip,
    [impHostname]: impNode.ip,
    geoffcloud: geoffcloudNode.ip,
    'geoffcloud-home': homeServerNode.ip,
  },

  // Each tag also owns itself: Pulumi's OAuth client carries tag:cloud and tag:imp,
  // and a client may mint keys only for tags its own tags own.
  tagOwners: {
    [tags.cloud]: ['autogroup:admin', tags.cloud],
    [tags.imp]: ['autogroup:admin', tags.imp],

    // the prod apply job's runner, an ephemeral node that joins through the deploy workflow's
    // federated identity (tag:cloud-deploy); owns itself, so that identity may mint keys for it
    [tags.cloudDeploy]: ['autogroup:admin', tags.cloudDeploy],

    // the server at the owner's home, a tag of its own because imps' impd nodes carry tag:imp too,
    // and none of them may get an SSH rule. Separate grants have it as a source, one per relay
    [tags.cloudHome]: ['autogroup:admin', tags.cloudHome],

    // the switch-host and switch-home jobs' runners join with a federated identity of their own
    // (environment host-switch); owns itself likewise. Only this tag may ssh to a host, so the prod
    // apply job's runner, which holds the cluster's credentials, cannot
    [tags.cloudHostSwitch]: ['autogroup:admin', tags.cloudHostSwitch],

    // the tag that a federated identity of its own gives the boxxy deploy job's runner; owns itself
    // for the same reason
    [tags.boxxyDeploy]: ['autogroup:admin', tags.boxxyDeploy],
  },
  grants: [
    // members reach every device on every port but k3s's API port; tagged nodes get only what a
    // grant gives them
    { src: ['autogroup:member'], dst: ['*'], ip: allButK3sAPI },

    { src: [tags.imp], dst: [tags.imp], ip: [impAPIPort] },

    // the atc gateway on a cloud host → atc's daemon on the PC; last, so adding it
    // shifts no other grant
    { src: [tags.cloud], dst: ['home-pc'], ip: [`tcp:${homePC.daemonPort}`] },

    // the cluster's probe of imp's /health → imp's node, 443 only; last, so
    // adding it shifts no other grant
    { src: [tags.cloud], dst: [impHostname], ip: [`tcp:${impNode.httpsPort}`] },

    // members → nixie's web client and API on the host's 443. The first grant already covers it;
    // this one names the route, so it stays open if that grant narrows. Last, so adding it shifts
    // no other grant
    { src: ['autogroup:member'], dst: ['geoffcloud'], ip: [`tcp:${geoffcloudNode.httpsPort}`] },

    // nixie's route to impd: nixie's pod, as tag:cloud → imp's node, 443 only. It repeats the probe's
    // grant and gives nothing beyond it; grants union, so removing it breaks nixie once the probe's
    // grant no longer covers this route. Last, so adding it shifts no other grant
    { src: [tags.cloud], dst: [impHostname], ip: [`tcp:${impNode.httpsPort}`] },

    // the prod apply job → k3s's API on the host: Pulumi drives the cluster through it. Last, so
    // adding it shifts no other grant
    { src: [tags.cloudDeploy], dst: ['geoffcloud'], ip: [`tcp:${k3sAPIPort}`] },

    // members keep k3s's API port on every device but the host, which is the only tag:cloud node,
    // so a k3s credential copied off the host works from no member device. Last, so adding it
    // shifts no other grant
    {
      src: ['autogroup:member'],
      dst: ['autogroup:member', tags.imp, tags.cloudDeploy, tags.cloudHome],
      ip: [`tcp:${k3sAPIPort}`],
    },

    // the operator's Pulumi runs (preview, up, drift) on home-pc → k3s's API on the host. kubectl
    // by hand runs on the host over Tailscale SSH and needs no grant here. Last, so adding it
    // shifts no other grant
    { src: ['home-pc'], dst: ['geoffcloud'], ip: [`tcp:${k3sAPIPort}`] },

    // the prod apply job → Grafana's NodePort on the host: Pulumi's Grafana provider reads Grafana's
    // service accounts on each refresh. Last, so adding it shifts no other grant
    { src: [tags.cloudDeploy], dst: ['geoffcloud'], ip: [grafanaNodePort] },

    // the prod apply job → impd's API on imp's node, 443 only. The port also serves the imps' HTTPS
    // routes, as it does for tag:cloud. Last, so adding it shifts no other grant
    { src: [tags.cloudDeploy], dst: [impHostname], ip: [`tcp:${impNode.httpsPort}`] },

    // hq's boxxy deploy job → the boxxy server's NodePort on the host, which serves the server
    // alone. Never the host's 443: nixie's Traefik serves nixie's and pepys's names there too.
    // Last, so adding it shifts no other grant
    { src: [tags.boxxyDeploy], dst: ['geoffcloud'], ip: [boxxyServerNodePort] },

    // the switch-host job → the host's sshd, which its SSH rule below lets in as root. Last, so
    // adding it shifts no other grant
    { src: [tags.cloudHostSwitch], dst: [tags.cloud], ip: [sshPort] },

    // the switch-home job → the home server's sshd, likewise. Last, so adding it shifts no other
    // grant
    { src: [tags.cloudHostSwitch], dst: [tags.cloudHome], ip: [sshPort] },

    // the nightly copy → the home server's OpenSSH, on a port of its own because Tailscale SSH has
    // 22 there. One node by address, so no later home node is reached. Last, so adding it shifts no
    // other grant
    { src: [tags.cloud], dst: ['geoffcloud-home'], ip: [`tcp:${homeServerNode.sshPort}`] },

    // the atc gateway on the host → atc's daemon on the home server. Last, so adding it shifts no
    // other grant
    { src: [tags.cloud], dst: ['geoffcloud-home'], ip: [`tcp:${homeServerNode.daemonPort}`] },

    // the home server's agent sessions → pepys ingest, through the host's relay for that server.
    // Last, so adding it shifts no other grant
    { src: [tags.cloudHome], dst: ['geoffcloud'], ip: [telemetryRelayPort] },

    // the home server's agent sessions → 1Password Connect, through the host's relay for that
    // server. Last, so adding it shifts no other grant
    { src: [tags.cloudHome], dst: ['geoffcloud'], ip: [connectRelayPort] },

    // the home server's agent sessions → the stickybeak API, through the host's relay for that
    // server. Last, so adding it shifts no other grant
    { src: [tags.cloudHome], dst: ['geoffcloud'], ip: [stickybeakRelayPort] },

    // boxxy's bug builds on the home server → their Grafana MCP server, through the host's relay for
    // that server. Last, so adding it shifts no other grant
    { src: [tags.cloudHome], dst: ['geoffcloud'], ip: [grafanaRelayPort] },

    // The release runner and OVH's drift check reach home impd. Append so no other grant moves.
    { src: [tags.cloudDeploy], dst: ['geoffcloud-home'], ip: [homeImpdPort] },
    { src: [tags.cloud], dst: ['geoffcloud-home'], ip: [homeImpdPort] },
    {
      src: ['geoffcloud'],
      dst: ['geoffcloud-home'],
      ip: [`tcp:${topology.nodeExporter.homePort}`],
    },
    {
      src: ['geoffcloud-home'],
      dst: ['geoffcloud'],
      ip: [`tcp:${getExposurePort(exposure, 'home-journal-relay')}`],
    },
  ],
  ssh: [
    {
      action: 'check',
      src: ['autogroup:member'],
      dst: ['autogroup:self'],
      users: ['autogroup:nonroot', 'root'],
    },

    // tailnet SSH to cloud hosts and the home server, admins only. accept, not check: scripts and agents
    // SSH unattended, and check mode asks for a browser login every 12 hours.
    {
      action: 'accept',
      src: ['autogroup:admin'],
      dst: [tags.cloud, tags.cloudHome],
      users: ['autogroup:nonroot', 'root'],
    },

    // the switch-host and switch-home jobs → root on cloud hosts and the home server, to copy the
    // build and activate it (scripts/switch-geoffcloud.sh --unattended). The only rule for a tagged source: the prod apply
    // job's tag gets no SSH. accept, since the job is unattended
    {
      action: 'accept',
      src: [tags.cloudHostSwitch],
      dst: [tags.cloud, tags.cloudHome],
      users: ['root'],
    },
  ],
};
