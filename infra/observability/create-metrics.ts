import type { Provider } from '@pulumi/kubernetes';
import type { Namespace } from '@pulumi/kubernetes/core/v1';
import { Chart } from '@pulumi/kubernetes/helm/v4';
import type { Output } from '@pulumi/pulumi';
import { createEgressAllow } from '../shared/create-egress-allow.ts';
import { egressAllows } from '../shared/egress-allows.ts';
import { buildMetricsValues } from './build-metrics-values.ts';
import { makeDeleteBeforeReplaceTransform } from './make-delete-before-replace-transform.ts';
import { metricsChart } from './metrics-chart.ts';

export function createMetrics(
  ns: Namespace,
  grafanaPassword: Output<string>,
  cluster: Provider,
): Chart {
  createEgressAllow(egressAllows.prometheus, ns.metadata.name, { provider: cluster });

  return new Chart(
    'kube-prometheus-stack',
    {
      namespace: ns.metadata.name,
      ...metricsChart,
      values: buildMetricsValues({ password: grafanaPassword }),
    },

    // A change to a fixed-name Secret of the chart replaces it, so the old one goes first.
    { provider: cluster, transforms: [makeDeleteBeforeReplaceTransform(cluster)] },
  );
}
