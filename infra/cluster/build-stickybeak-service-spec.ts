import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { stickybeakLabels } from './build-stickybeak-spec.ts';

// The API's Service: the target of its tailnet route through nixie's Traefik, on the pinned
// ClusterIP that the host's relay dials for the imps. A cluster rebuild must keep that address free.
export function buildStickybeakServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    clusterIP: topology.stickybeak.clusterIP,
    selector: stickybeakLabels,
    ports: [{ name: 'api', port: stickybeakNames.apiPort, targetPort: 'api' }],
  };
}
