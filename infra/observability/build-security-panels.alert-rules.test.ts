import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { atcSecurityEvents } from './atc-security-events.ts';
import { buildSecurityPanels } from './build-security-panels.ts';

// promtool evaluates the Owner sign-ins panel over series shaped like Alloy's counters, which Alloy
// makes at each label set's first event
test("it counts the owner's first sign-in by its outcome and method", async () => {
  const temp = createTempDir('build-security-panels-');
  const panel = buildSecurityPanels().find((candidate) => candidate.title === 'Owner sign-ins');
  const events = atcSecurityEvents.eventsMetric;

  await writeFile(join(temp.path, 'rules.json'), JSON.stringify({ groups: [] }));

  await writeFile(
    join(temp.path, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '1m',
      tests: [
        {
          interval: '1m',
          input_series: [
            {
              series: `${events}{kind="owner_auth", outcome="succeeded", method="passkey", route="/login"}`,
              values: '_x11 1x4',
            },
            {
              series: `${events}{kind="consent", outcome="allowed", route="/consent"}`,
              values: '0+1x15',
            },
          ],
          promql_expr_test: [
            {
              expr: panel?.expr,
              eval_time: '15m',
              exp_samples: [{ labels: '{outcome="succeeded", method="passkey"}', value: 1 }],
            },
          ],
        },
      ],
    }),
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: temp.path,
    cwd: temp.path,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
