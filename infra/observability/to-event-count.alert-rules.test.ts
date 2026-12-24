import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { toEventCount } from './to-event-count.ts';

// promtool evaluates the count over series shaped like Alloy's counters of the atc gateway's events
async function setupTest() {
  const temp = createTempDir('to-event-count-');

  await writeFile(join(temp.path, 'rules.json'), JSON.stringify({ groups: [] }));

  return { tempDirectory: temp.path };
}

test.each([
  {
    behaviour: 'counts a series that Alloy makes at its first event',
    series: [{ series: 'events_total{kind="owner_auth"}', values: '_x11 1x4' }],
    samples: [{ labels: 'events_total{kind="owner_auth"}', value: 1 }],
  },
  {
    behaviour: 'counts the rise of a series that held events before the window',

    // increase() reads the samples at 11m to 15m, and stretches their rise of 3 over 4 minutes to
    // the window's 5
    series: [{ series: 'events_total{kind="owner_auth"}', values: '2x12 5x3' }],
    samples: [{ labels: '{kind="owner_auth"}', value: 3.75 }],
  },
  {
    behaviour: 'counts a whole series again after Alloy restarts',
    series: [
      { series: 'events_total{kind="owner_auth", instance="alloy"}', values: '2x11 1x4' },
      { series: 'process_start_time_seconds{instance="alloy"}', values: '0x11 720x4' },
    ],
    samples: [{ labels: 'events_total{kind="owner_auth", instance="alloy"}', value: 1 }],
  },
  {
    behaviour: 'counts no event in a window with none',
    series: [{ series: 'events_total{kind="owner_auth"}', values: '2x15' }],
    samples: [{ labels: '{kind="owner_auth"}', value: 0 }],
  },
])('it $behaviour', async (row) => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.tempDirectory, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '1m',
      tests: [
        {
          interval: '1m',
          input_series: row.series,
          promql_expr_test: [
            {
              expr: toEventCount('events_total', '5m'),
              eval_time: '15m',
              exp_samples: row.samples,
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
