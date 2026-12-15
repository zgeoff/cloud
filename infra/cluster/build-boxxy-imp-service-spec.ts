import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { boxxyLabels, boxxyPort } from './build-boxxy-spec.ts';

// The server's /rpc for the imps, on the ClusterIP the host's imp relay dials. A Service's
// clusterIP is immutable, so the relay's pinned address takes a Service of its own beside the
// NodePort one.
export function buildBoxxyImpServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    clusterIP: topology.boxxy.impClusterIP,
    selector: boxxyLabels,
    ports: [{ name: 'rpc', port: boxxyPort, targetPort: 'rpc' }],
  };
}
