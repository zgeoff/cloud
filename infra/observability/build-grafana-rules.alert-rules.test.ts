import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pick } from '@zgeoff/std';
import { createTempDir } from '@zgeoff/testing/fs';
import { grafanaRuleCases } from '../src/test-utils/grafana-rule-cases.ts';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildGrafanaRules } from './build-grafana-rules.ts';
import { buildPrometheusRuleFile } from './build-prometheus-rule-file.ts';
import { ruleEvaluationSeconds } from './rule-evaluation-seconds.ts';

// promtool evaluates the case's rule alone, at Grafana's cadence, because a case that spans days
// evaluates it thousands of times. The rule file keeps only the summary and scrapedAt annotations,
// which render the query's value; Grafana's own rendering was checked against a local Grafana.
async function setupTest(name: string) {
  const temp = createTempDir('build-grafana-rules-');
  const file = buildPrometheusRuleFile(buildGrafanaRules(grafanaRuleCases.inputs));

  await writeFile(
    join(temp.path, 'rules.json'),
    JSON.stringify({
      groups: file.groups.map((group) => ({
        name: group.name,
        rules: group.rules
          .filter((rule) => rule.alert === name)
          .map((rule) => ({
            alert: rule.alert,
            expr: rule.expr,
            for: rule.for,
            labels: rule.labels,
            annotations: pick(rule.annotations, ['summary', 'scrapedAt']),
          })),
      })),
    }),
  );

  return { tempDirectory: temp.path };
}

test.each(grafanaRuleCases.cases)('it evaluates $rule so it $behaviour', async (row) => {
  const ctx = await setupTest(row.rule);

  await writeFile(
    join(ctx.tempDirectory, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: row.evaluationInterval ?? `${ruleEvaluationSeconds}s`,
      tests: [
        {
          interval: row.interval ?? '1m',
          input_series: row.series,
          alert_rule_test: [
            {
              eval_time: row.evalTime,
              alertname: row.rule,
              exp_alerts: row.alerts.map((alert) => ({
                exp_labels: alert.labels,
                exp_annotations: alert.annotations,
              })),
            },
          ],
        },
      ],
    }),
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.tempDirectory,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
