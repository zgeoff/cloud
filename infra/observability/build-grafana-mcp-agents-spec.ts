import type { input } from '@pulumi/kubernetes/types';
import type { Output } from '@pulumi/pulumi';
import { topology } from '@zgeoff/cloud-topology';
import {
  grafanaMCPAgentsCallerTokenKey,
  grafanaMCPAgentsViewerTokenKey,
} from './build-grafana-mcp-agents-secret-args.ts';
import { buildGrafanaMCPDeploymentSpec } from './build-grafana-mcp-deployment-spec.ts';

export const grafanaMCPAgentsLabels = { app: 'grafana-mcp-agents' };

export function buildGrafanaMCPAgentsSpec(
  tokenSecret: Output<string>,
): input.apps.v1.DeploymentSpec {
  return buildGrafanaMCPDeploymentSpec({
    labels: grafanaMCPAgentsLabels,
    port: topology.grafanaMCPAgents.port,

    // impd's broker drops the guest's Host header, so each request names the relay the broker dials
    allowedHosts: [
      `${topology.podman.bridgeAddress}:${topology.grafanaMCPAgents.homeServerRelayPort}`,
    ],
    args: [
      // metrics, logs and alert history. The api tools stay out because they skip the limits below
      '--enabled-tools',
      'datasource,prometheus,loki,annotations',

      // Loki takes one query's memory from every caller's, so a wide search is refused before it runs
      '--loki-guardrail-mode',
      'enforce',
      '--loki-guardrail-on-estimate-failure',
      'block',
      '--loki-guardrail-max-bytes',
      '200000000',
      '--loki-guardrail-max-range',
      '168h',
      '--prometheus-guardrail-mode',
      'enforce',
      '--datasource-max-concurrent-queries',
      '2',
    ],
    tokens: [
      {
        name: 'GRAFANA_SERVICE_ACCOUNT_TOKEN',
        valueFrom: { secretKeyRef: { name: tokenSecret, key: grafanaMCPAgentsViewerTokenKey } },
      },

      // with this set, the server answers 401 to a request without the token
      {
        name: 'MCP_GRAFANA_SERVER_TOKEN',
        valueFrom: { secretKeyRef: { name: tokenSecret, key: grafanaMCPAgentsCallerTokenKey } },
      },
    ],
  });
}
