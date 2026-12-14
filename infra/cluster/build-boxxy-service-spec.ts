import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { boxxyLabels, boxxyPort } from './build-boxxy-spec.ts';

// The server's Service: the target of its tailnet route through nixie's Traefik, and a NodePort,
// which k3s binds to the tailnet range only. Traefik's 443 serves other apps' names too, so the
// tailnet policy grants hq's deploy job the NodePort alone.
export function buildBoxxyServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'NodePort',
    selector: boxxyLabels,
    ports: [
      {
        name: 'rpc',
        port: boxxyPort,
        targetPort: 'rpc',
        nodePort: topology.boxxy.serverNodePort,
      },
    ],
  };
}
