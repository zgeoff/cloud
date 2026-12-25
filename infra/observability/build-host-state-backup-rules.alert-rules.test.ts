import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildHostStateBackupRules } from './build-host-state-backup-rules.ts';

// promtool tests the rule against series shaped like the one that
// nixos/modules/host-state-backup.sh writes.
async function setupTest() {
  const temp = createTempDir('host-state-backup-alerts-');
  const config = join(temp.path, 'config');

  await mkdir(config);

  await writeFile(
    join(config, 'rules.json'),
    JSON.stringify({ groups: [buildHostStateBackupRules()] }),
  );

  return { tempDirectory: temp.path, config };
}

test.each([
  {
    behaviour: 'reports a last backup over 36 hours old',
    series: [{ series: 'host_state_backup_last_success_timestamp_seconds', values: '0x2200' }],
    evalTime: '36h11m',
    alerts: [
      {
        exp_labels: { severity: 'warning' },
        exp_annotations: {
          summary:
            "geoffcloud-ovh's host state backup has reported no success in the last 36 hours, or reports nothing at all.",
          description:
            "Follow 'Find why a backup is missing' in docs/runbooks/host-state-backup.md.",
        },
      },
    ],
  },
  {
    behaviour: 'stays quiet on a last backup 36 hours old',
    series: [{ series: 'host_state_backup_last_success_timestamp_seconds', values: '0x2200' }],
    evalTime: '36h',
    alerts: [],
  },
  {
    behaviour: 'reports a host that has recorded no backup',
    series: [{ series: 'up{job="node-exporter"}', values: '1x40' }],
    evalTime: '15m',
    alerts: [
      {
        exp_labels: { severity: 'warning' },
        exp_annotations: {
          summary:
            "geoffcloud-ovh's host state backup has reported no success in the last 36 hours, or reports nothing at all.",
          description:
            "Follow 'Find why a backup is missing' in docs/runbooks/host-state-backup.md.",
        },
      },
    ],
  },
])('it $behaviour', async (row) => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '1m',
      tests: [
        {
          interval: '1m',
          input_series: row.series,
          alert_rule_test: [
            {
              eval_time: row.evalTime,
              alertname: 'HostStateBackupStale',
              exp_alerts: row.alerts,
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
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
