import type { Provider } from '@pulumi/kubernetes';
import { ConfigMap, Service } from '@pulumi/kubernetes/core/v1';
import type { Namespace } from '@pulumi/kubernetes/core/v1';
import { Chart } from '@pulumi/kubernetes/helm/v4';
import type { Output } from '@pulumi/pulumi';
import { RandomPassword } from '@pulumi/random';
import { Provider as GrafanaProvider } from '@pulumiverse/grafana';
import { exposure, topology } from '@zgeoff/cloud-topology';
import { createNamespace } from '../shared/create-namespace.ts';
import { getExposurePort } from '../shared/get-exposure-port.ts';
import type { BoxxyAlertFeedGrafana } from '../shared/types.ts';
import { alloyChart } from './alloy-chart.ts';
import { buildAlloyConfigMapArgs } from './build-alloy-config-map-args.ts';
import { buildAlloyValues } from './build-alloy-values.ts';
import { buildGrafanaProviderArgs } from './build-grafana-provider-args.ts';
import { buildGrafanaRules } from './build-grafana-rules.ts';
import { createDashboards } from './create-dashboards.ts';
import { createGrafanaAlerting } from './create-grafana-alerting.ts';
import { createGrafanaMCPAgents } from './create-grafana-mcp-agents.ts';
import { createGrafanaMCP } from './create-grafana-mcp.ts';
import { createMetrics } from './create-metrics.ts';
import { createMonitors } from './create-monitors.ts';
import { createViewerServiceAccounts } from './create-viewer-service-accounts.ts';
import { grafanaServiceURL } from './grafana-service-url.ts';
import { grafanaTailnetURL } from './grafana-tailnet-url.ts';
import { lokiValues } from './loki-values.ts';
import { observabilityNamespace } from './observability-namespace.ts';
import type { AlertRuleInputs } from './types.ts';

const grafanaNodePort = topology.k3s.grafanaNodePort;

interface ClusterObservabilityInputs {
  // the owner's backup Discord channel, which Grafana posts owner alerts and AlertUnclaimed to
  readonly backupWebhookURL: Output<string>;

  // the Viewer token that Grafana's MCP server reads Grafana with
  readonly grafanaMCPToken: Output<string>;

  // the token that boxxy's bug builds send to their Grafana MCP server, which impd's broker adds
  readonly grafanaMCPAgentsToken: Output<string>;
}

interface ClusterObservabilityOutputs {
  readonly grafanaURL: string;
  readonly grafanaAdminPassword: Output<string>;
  readonly alertFeedGrafana: BoxxyAlertFeedGrafana;
}

export function createClusterObservability(
  cluster: Provider,
  inputs: ClusterObservabilityInputs,
  monitors: AlertRuleInputs,
): ClusterObservabilityOutputs {
  const opts = { provider: cluster };
  const ns = createNamespace(observabilityNamespace, cluster);

  const adminPassword = new RandomPassword('grafana-admin', { length: 32, special: false });

  const metrics = createMetrics(ns, adminPassword.result, cluster);

  const logs = new Chart(
    'loki',
    {
      namespace: ns.metadata.name,
      chart: 'oci://ghcr.io/grafana/helm-charts/loki',
      version: '7.3.0',
      values: lokiValues,
    },
    opts,
  );

  createLogShipper(ns, [logs, metrics], cluster);
  createMonitors(ns, monitors, { provider: cluster, dependsOn: [metrics] });
  createDashboards(ns, cluster);
  createGrafanaMCP(ns, inputs.grafanaMCPToken, cluster);

  createGrafanaMCPAgents(
    ns,
    { viewer: inputs.grafanaMCPToken, caller: inputs.grafanaMCPAgentsToken },
    cluster,
  );

  // the prod deploy's runner reaches the host by its tailnet address, with no MagicDNS name
  const grafanaProvider = new GrafanaProvider(
    'grafana',
    buildGrafanaProviderArgs(
      `http://${topology.tailnet.nodes.geoffcloud.address}:${grafanaNodePort}`,
      adminPassword.result,
    ),
  );

  const alertFeedToken = createViewerServiceAccounts({
    provider: grafanaProvider,
    grafana: metrics,
  });

  createGrafanaAlerting({
    provider: grafanaProvider,
    rules: buildGrafanaRules(monitors),
    backupWebhookURL: inputs.backupWebhookURL,
    grafana: metrics,
  });

  return {
    grafanaURL: grafanaTailnetURL,
    grafanaAdminPassword: adminPassword.result,
    alertFeedGrafana: { url: grafanaServiceURL, token: alertFeedToken },
  };
}

function createLogShipper(ns: Namespace, dependsOn: Chart[], cluster: Provider): Chart {
  const config = new ConfigMap('alloy-config', buildAlloyConfigMapArgs(ns.metadata.name), {
    provider: cluster,
  });

  // Keep the relay's address separate from the chart's existing metrics Service.
  const journal = new Service(
    'home-journal',
    {
      metadata: { namespace: ns.metadata.name },
      spec: {
        clusterIP: topology.homeJournalIP,
        selector: { 'app.kubernetes.io/name': 'alloy', 'app.kubernetes.io/instance': 'alloy' },
        ports: [{ name: 'journal', port: getExposurePort(exposure, 'home-journal-relay') }],
      },
    },
    { provider: cluster },
  );

  return new Chart(
    'alloy',

    // Pulumi names the ConfigMap, so a config change creates the new one, points the DaemonSet at
    // it, which rolls Alloy, and deletes the old one.
    { namespace: ns.metadata.name, ...alloyChart, values: buildAlloyValues(config.metadata.name) },
    { provider: cluster, dependsOn: [...dependsOn, journal] },
  );
}
