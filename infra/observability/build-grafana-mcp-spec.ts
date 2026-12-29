import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import { getExposurePort } from '../shared/get-exposure-port.ts';
import { buildGrafanaMCPDeploymentSpec } from './build-grafana-mcp-deployment-spec.ts';
import { grafanaMCPTokenKey } from './build-grafana-mcp-secret-args.ts';

export const grafanaMCPLabels = { app: 'grafana-mcp' };
const relayPort = getExposurePort(exposure, 'grafana-mcp-relay');

export function buildGrafanaMCPSpec(tokenSecret: Output<string>): input.apps.v1.DeploymentSpec {
  return buildGrafanaMCPDeploymentSpec({
    labels: grafanaMCPLabels,
    port: topology.grafanaMCP.port,

    // a client on home-pc dials the host's relay, so its Host header names the host and the relay's
    // port
    allowedHosts: [
      `${topology.tailnet.nodes.geoffcloud.address}:${relayPort}`,
      `geoffcloud-ovh:${relayPort}`,
    ],
    args: [],
    tokens: [
      {
        name: 'GRAFANA_SERVICE_ACCOUNT_TOKEN',
        valueFrom: { secretKeyRef: { name: tokenSecret, key: grafanaMCPTokenKey } },
      },
    ],
  });
}
