import { topology } from '@zgeoff/cloud-topology';

// Grafana by the host's MagicDNS name, which opens from an imp or the PC. The NixOS firewall trusts
// tailscale0 and opens no public port, so it works from the tailnet alone.
export const grafanaTailnetURL = `http://geoffcloud:${topology.k3s.grafanaNodePort}`;
