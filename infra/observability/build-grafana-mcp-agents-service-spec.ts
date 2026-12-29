import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { grafanaMCPAgentsLabels } from './build-grafana-mcp-agents-spec.ts';

// The host's relay dials this address, so a cluster rebuild must keep it free.
export function buildGrafanaMCPAgentsServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    clusterIP: topology.grafanaMCPAgents.clusterIP,
    selector: grafanaMCPAgentsLabels,
    ports: [{ name: 'mcp', port: topology.grafanaMCPAgents.port, targetPort: 'mcp' }],
  };
}
