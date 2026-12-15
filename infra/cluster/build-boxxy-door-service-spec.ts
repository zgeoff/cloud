import type { input } from '@pulumi/kubernetes/types';
import { boxxyDoorPort, boxxyLabels } from './build-boxxy-spec.ts';

// The public door's Service. A NodePort Service opens a node port for each of its ports, so the door
// has a Service of its own, a ClusterIP that the shared tunnel's connector reaches.
export function buildBoxxyDoorServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    selector: boxxyLabels,
    ports: [{ name: 'door', port: boxxyDoorPort, targetPort: 'door' }],
  };
}
