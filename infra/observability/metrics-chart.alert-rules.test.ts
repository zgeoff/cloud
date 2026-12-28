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

  const built = buildMetricsValues({ password: output('grafana-test-password') });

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

// Grafana evaluates every alert rule, so the chart renders recording rules alone and no
// Alertmanager
test('it renders no alerting rule and no alertmanager, and keeps the recording rules', async () => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'helm',
    args: ['template', ctx.release, ctx.chart, '--namespace', 'observability', '-f', ctx.values],
    tempDirectory: ctx.tempDirectory,
  });

  const resource = z.looseObject({
    kind: z.string(),
    spec: z
      .looseObject({
        groups: z
          .array(
            z.object({
              rules: z.array(
                z.looseObject({ alert: z.string().optional(), record: z.string().optional() }),
              ),
            }),
          )
          .optional(),
      })
      .optional(),
  });

  const resources = result.stdout
    .split(/^---$/mu)
    .map((document) => Bun.YAML.parse(document))
    .filter((document) => document !== null)
    .map((document) => resource.parse(document));

  const rules = resources
    .filter((document) => document.kind === 'PrometheusRule')
    .flatMap((document) => document.spec?.groups ?? [])
    .flatMap((group) => group.rules);

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr,
    alerts: rules.flatMap((rule) => rule.alert ?? []),
    hasRecordingRules: rules.some((rule) => rule.record !== undefined),
    alertmanagers: resources.filter((document) => document.kind === 'Alertmanager').length,
  }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    alerts: [],
    hasRecordingRules: true,
    alertmanagers: 0,
  });
});
