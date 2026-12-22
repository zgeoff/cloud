import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildAlertRules } from './build-alert-rules.ts';

// promtool tests both rules against the probe_success that build-nixie-probe-values.ts's modules
// measure per readiness body: a failing turns part or a missing one is 0 under nixie_turns, and a
// degraded body is 0 under nixie_status.
async function setupTest() {
  const temp = createTempDir('nixie-alerts-');
  const config = join(temp.path, 'config');

  await mkdir(config);

  await writeFile(
    join(config, 'rules.json'),
    JSON.stringify({
      groups: buildAlertRules({
        nixieReadinessURL: 'http://nixie.example.invalid/health/ready',
      }),
    }),
  );

  return { tempDirectory: temp.path, config };
}

// each target's series holds its value for 20 minutes, read at 16 minutes, past
// NixieTurnsFailing's 5 minute hold and NixieDegraded's 15 minute one
test.each([
  {
    behaviour: 'fires NixieTurnsFailing when the turns probe measures a failing body',
    target: 'nixie-turns',
    alert: 'NixieTurnsFailing',
    probeSuccess: 0,
    alerts: [
      {
        exp_labels: { severity: 'critical', target: 'nixie-turns' },
        exp_annotations: {
          summary:
            "nixie's turns keep failing, or http://nixie.example.invalid/health/ready does not report them passing.",
        },
      },
    ],
  },
  {
    behaviour: 'keeps NixieTurnsFailing quiet when the turns probe measures a clear body',
    target: 'nixie-turns',
    alert: 'NixieTurnsFailing',
    probeSuccess: 1,
    alerts: [],
  },
  {
    behaviour: 'fires NixieDegraded when the status probe measures a degraded body',
    target: 'nixie-status',
    alert: 'NixieDegraded',
    probeSuccess: 0,
    alerts: [
      {
        exp_labels: { severity: 'warning', target: 'nixie-status' },
        exp_annotations: {
          summary:
            'nixie at http://nixie.example.invalid/health/ready reports degraded or unready, or does not answer; its body names the part.',
        },
      },
    ],
  },
  {
    behaviour: 'keeps NixieDegraded quiet when the status probe measures a ready body',
    target: 'nixie-status',
    alert: 'NixieDegraded',
    probeSuccess: 1,
    alerts: [],
  },
])('it $behaviour', async (row) => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '30s',
      tests: [
        {
          interval: '30s',
          input_series: [
            { series: `probe_success{target="${row.target}"}`, values: `${row.probeSuccess}x40` },
          ],
          alert_rule_test: [{ eval_time: '16m', alertname: row.alert, exp_alerts: row.alerts }],
        },
      ],
    }),
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
