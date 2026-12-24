import { buildRuleMetadata } from './build-rule-metadata.ts';
import type { GrafanaRule } from './types.ts';

interface PrometheusAlertRule {
  readonly alert: string;
  readonly expr: string;
  readonly for: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
}

interface PrometheusRuleFile {
  readonly groups: readonly {
    readonly name: string;
    readonly rules: readonly PrometheusAlertRule[];
  }[];
}

// The rules as a Prometheus rule file, one group per folder, for promtool to test. Grafana's
// threshold step becomes a comparison on the query, so promtool tests the query, the threshold and
// the hold that Grafana evaluates.
export function buildPrometheusRuleFile(rules: readonly GrafanaRule[]): PrometheusRuleFile {
  const folders = [...new Set(rules.map((rule) => rule.folder))];

  return {
    groups: folders.map((folder) => ({
      name: folder,
      rules: rules.filter((rule) => rule.folder === folder).map((rule) => toPrometheusRule(rule)),
    })),
  };
}

function toPrometheusRule(rule: GrafanaRule): PrometheusAlertRule {
  const metadata = buildRuleMetadata(rule);

  return {
    alert: rule.name,
    expr: `(${rule.query}) ${rule.threshold.op} ${rule.threshold.value}`,
    for: rule.for,
    labels: metadata.labels,
    annotations: metadata.annotations,
  };
}
