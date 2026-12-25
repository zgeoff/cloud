import { topology } from '@zgeoff/cloud-topology';

// Grafana by the host's tailnet address, which stays when the host's name changes. The NixOS firewall
// trusts tailscale0 and opens no public port, so it works from the tailnet alone.
export const grafanaTailnetURL = `http://${topology.tailnet.nodes.geoffcloud.address}:${topology.k3s.grafanaNodePort}`;
