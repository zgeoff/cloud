import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { output } from '@pulumi/pulumi';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { resolveAlertToolsDir } from '../src/test-utils/resolve-alert-tools-dir.ts';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildMetricsValues } from './build-metrics-values.ts';
import { metricsChart } from './metrics-chart.ts';

// The pinned Helm renders the chart that metrics-chart.ts pins with the values that
// build-metrics-values.ts builds, as Pulumi's Chart does.
async function setupTest() {
  const temp = createTempDir('metrics-chart-');

  // the archive that scripts/install-alert-tools.ts pulled into the tools' cache and checked against
  // its pinned digest; a test never downloads it
  const chart = join(
    resolveAlertToolsDir(),
    'charts',
    `${basename(metricsChart.chart)}-${metricsChart.version}.tgz`,
  );

  invariant(existsSync(chart), `${chart} is missing; run bun scripts/install-alert-tools.ts`);

  const built = buildMetricsValues({
    password: output('grafana-test-password'),
    nodePort: 30_300,
  });

  // Helm reads the password as text, and the builder takes it as an Output
  const grafana = z.looseObject({}).parse(built['grafana']);
  const values = join(temp.path, 'values.json');

  await writeFile(
    values,
    JSON.stringify({ ...built, grafana: { ...grafana, adminPassword: 'grafana-test-password' } }),
  );

  return { tempDirectory: temp.path, release: 'kube-prometheus-stack', chart, values };
}

// server-side apply merges the strategy into the live Deployment's, and the apply owns only the
// strategy fields that the chart renders
test('it renders the grafana deployment strategy as recreate with no rolling update block', async () => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'helm',
    args: [
      'template',
      ctx.release,
      ctx.chart,
      '--namespace',
      'observability',
      '-f',
      ctx.values,
      '--show-only',
      'charts/grafana/templates/deployment.yaml',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(Bun.YAML.parse(result.stdout)).toHaveProperty('spec.strategy', { type: 'Recreate' });
});

// every change to the claim's spec makes Pulumi replace it
test('it renders the grafana claim on the retaining class with no volume name', async () => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'helm',
    args: [
      'template',
      ctx.release,
      ctx.chart,
      '--namespace',
      'observability',
      '-f',
      ctx.values,
      '--show-only',
      'charts/grafana/templates/pvc.yaml',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(Bun.YAML.parse(result.stdout)).toHaveProperty('spec', {
    accessModes: ['ReadWriteOnce'],
    resources: { requests: { storage: '1Gi' } },
    storageClassName: 'local-path-retain',
  });
});

test('it renders the node exporter alerts with no major page faults or memory utilization rule', async () => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'helm',
    args: [
      'template',
      ctx.release,
      ctx.chart,
      '--namespace',
      'observability',
      '-f',
      ctx.values,
      '--show-only',
      'templates/prometheus/rules-1.14/node-exporter.yaml',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  const entry = z.object({ alert: z.string().optional() });
  const group = z.object({ rules: z.array(entry) });
  const spec = z.object({ groups: z.array(group) });
  const rule = z.object({ spec }).parse(Bun.YAML.parse(result.stdout));

  const names = rule.spec.groups.flatMap((ruleGroup) =>
    ruleGroup.rules.flatMap((alertRule) => alertRule.alert ?? []),
  );

  const alerts = new Set(names);

  // build-alert-rules.ts builds the two that replace the chart's, and the chart's other node alerts
  // stay
  expect({
    NodeMemoryMajorPagesFaults: alerts.has('NodeMemoryMajorPagesFaults'),
    NodeMemoryHighUtilization: alerts.has('NodeMemoryHighUtilization'),
    NodeSystemSaturation: alerts.has('NodeSystemSaturation'),
  }).toStrictEqual({
    NodeMemoryMajorPagesFaults: false,
    NodeMemoryHighUtilization: false,
    NodeSystemSaturation: true,
  });
});
