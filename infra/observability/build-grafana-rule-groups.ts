import type { Input } from '@pulumi/pulumi';
import type { alerting, types } from '@pulumiverse/grafana';
import { buildRuleMetadata } from './build-rule-metadata.ts';
import { ruleEvaluationSeconds } from './rule-evaluation-seconds.ts';
import type { GrafanaFolder, GrafanaRule } from './types.ts';

export interface GrafanaRuleGroup {
  readonly folder: GrafanaFolder;
  readonly args: alerting.RuleGroupArgs;
}

// One Grafana rule group per folder. Each rule queries Prometheus as refId A, at the evaluation
// time, and its threshold step B is the rule's condition.
export function buildGrafanaRuleGroups(
  rules: readonly GrafanaRule[],
  folderUIDs: Readonly<Record<GrafanaFolder, Input<string>>>,
): readonly GrafanaRuleGroup[] {
  const folders = [...new Set(rules.map((rule) => rule.folder))];

  return folders.map((folder) => ({
    folder,
    args: {
      name: folder,
      folderUid: folderUIDs[folder],
      intervalSeconds: ruleEvaluationSeconds,
      rules: rules.filter((rule) => rule.folder === folder).map((rule) => buildGrafanaRule(rule)),
    },
  }));
}

// the chart's provisioned Prometheus datasource
const prometheusDatasourceUID = 'prometheus';
const queryWindowSeconds = 600;

const noDataStates = {
  alerting: 'Alerting',
  ok: 'OK',
} as const satisfies Record<GrafanaRule['noData'], string>;

const evaluatorTypes = { '>': 'gt', '<': 'lt', '==': 'eq', '!=': 'ne' } as const;

function buildGrafanaRule(rule: GrafanaRule): types.input.alerting.RuleGroupRule {
  const metadata = buildRuleMetadata(rule);

  return {
    name: rule.name,
    uid: rule.name,
    for: rule.for,
    condition: 'B',
    noDataState: noDataStates[rule.noData],

    // one dead datasource raises one alert, from the rule that watches it
    execErrState:
      rule.folder === 'alert-path' && rule.queryFailure === 'alerting' ? 'Alerting' : 'KeepLast',
    labels: metadata.labels,
    annotations: Object.fromEntries(
      Object.entries(metadata.annotations).map(([key, text]) => [key, toGrafanaTemplate(text)]),
    ),
    datas: [
      {
        refId: 'A',
        datasourceUid: prometheusDatasourceUID,
        relativeTimeRange: { from: queryWindowSeconds, to: 0 },
        model: JSON.stringify({
          refId: 'A',
          expr: rule.query,
          instant: true,
          range: false,
        }),
      },
      {
        refId: 'B',
        datasourceUid: '__expr__',
        relativeTimeRange: { from: 0, to: 0 },
        model: JSON.stringify({
          refId: 'B',
          type: 'threshold',
          expression: 'A',
          conditions: [
            {
              evaluator: {
                type: evaluatorTypes[rule.threshold.op],
                params: [rule.threshold.value],
              },
            },
          ],
        }),
      },
    ],
  };
}

// Grafana's $value holds every query's labels and value as text, and $values.A.Value holds query A's
// number, which is Prometheus's $value
function toGrafanaTemplate(text: string): string {
  return text.replaceAll(/\$value(?!\w)/gu, '$values.A.Value');
}
