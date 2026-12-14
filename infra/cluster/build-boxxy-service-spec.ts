import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { boxxyDoorPort, boxxyLabels, boxxyPort } from './build-boxxy-spec.ts';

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

// The public door's Service. A NodePort Service opens a node port for each of its ports, so the door
// has a Service of its own, a ClusterIP that the shared tunnel's connector reaches.
export function buildBoxxyDoorServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    selector: boxxyLabels,
    ports: [{ name: 'door', port: boxxyDoorPort, targetPort: 'door' }],
  };
}
