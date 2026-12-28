import type { input } from '@pulumi/kubernetes/types';
import { topology } from '@zgeoff/cloud-topology';
import { grafanaMCPLabels } from './build-grafana-mcp-spec.ts';

// The host's relay dials this address, so a cluster rebuild must keep it free. The Service stays a
// ClusterIP: kube-proxy forwards a NodePort's traffic outside the host's input rules, which admit
// home-pc alone to the relay.
export function buildGrafanaMCPServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    clusterIP: topology.grafanaMCP.clusterIP,
    selector: grafanaMCPLabels,
    ports: [{ name: 'mcp', port: topology.grafanaMCP.port, targetPort: 'mcp' }],
  };
}
