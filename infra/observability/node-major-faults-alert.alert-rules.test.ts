import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildAlertRules } from './build-alert-rules.ts';

// promtool tests NodeMemoryMajorPagesFaults against node-exporter's major fault and pressure stall
// counters, a minute apart. The faults rise by 83,000 a minute, about the rate that a wake's 250,000
// faults every 3 minutes averages.
async function setupTest() {
  const temp = createTempDir('node-major-faults-alert-');
  const config = join(temp.path, 'config');

  await mkdir(config);
  await writeFile(join(config, 'rules.json'), JSON.stringify({ groups: buildAlertRules() }));

  return { tempDirectory: temp.path, config };
}

test.each([
  // 1% of the time waiting on memory and 0.2% stalled on IO, as during the wake bursts
  {
    behaviour: 'stays silent on the wake faults while nothing stalls',
    faults: '0+83000x60',
    memoryWaiting: '0+0.6x60',
    ioStalled: '0+0.12x60',
    alertTests: [
      { eval_time: '10m', alertname: 'NodeMemoryMajorPagesFaults', exp_alerts: [] },
      { eval_time: '60m', alertname: 'NodeMemoryMajorPagesFaults', exp_alerts: [] },
    ],
  },

  // from 10m, 20% of the time waiting on memory
  {
    behaviour: 'fires within 10 minutes of the faults meeting a memory stall',
    faults: '0+83000x60',
    memoryWaiting: '0+0.6x10 6+12x50',
    ioStalled: '0+0.12x60',
    alertTests: [
      { eval_time: '13m', alertname: 'NodeMemoryMajorPagesFaults', exp_alerts: [] },
      {
        eval_time: '20m',
        alertname: 'NodeMemoryMajorPagesFaults',
        exp_alerts: [
          {
            exp_labels: { severity: 'warning', job: 'node-exporter', instance: 'stu-test:9100' },
            exp_annotations: {
              summary:
                'geoffcloud takes 1.383k major page faults a second while memory or IO stalls its tasks.',
            },
          },
        ],
      },
    ],
  },

  // from 10m, every task stalled on IO 15% of the time
  {
    behaviour: 'fires within 10 minutes of the faults meeting an io stall',
    faults: '0+83000x60',
    memoryWaiting: '0+0.6x60',
    ioStalled: '0+0.12x10 1.2+9x50',
    alertTests: [
      { eval_time: '13m', alertname: 'NodeMemoryMajorPagesFaults', exp_alerts: [] },
      {
        eval_time: '20m',
        alertname: 'NodeMemoryMajorPagesFaults',
        exp_alerts: [
          {
            exp_labels: { severity: 'warning', job: 'node-exporter', instance: 'stu-test:9100' },
            exp_annotations: {
              summary:
                'geoffcloud takes 1.383k major page faults a second while memory or IO stalls its tasks.',
            },
          },
        ],
      },
    ],
  },

  // 3 faults a second, the rate between bursts, beside 20% of the time waiting on memory
  {
    behaviour: 'stays silent on a memory stall without the faults',
    faults: '0+180x60',
    memoryWaiting: '0+12x60',
    ioStalled: '0+0.12x60',
    alertTests: [{ eval_time: '60m', alertname: 'NodeMemoryMajorPagesFaults', exp_alerts: [] }],
  },
])('it $behaviour', async (row) => {
  const ctx = await setupTest();

  const host = 'job="node-exporter",instance="stu-test:9100"';

  await writeFile(
    join(ctx.config, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '30s',
      tests: [
        {
          interval: '1m',
          input_series: [
            { series: `node_vmstat_pgmajfault{${host}}`, values: row.faults },
            {
              series: `node_pressure_memory_waiting_seconds_total{${host}}`,
              values: row.memoryWaiting,
            },
            { series: `node_pressure_io_stalled_seconds_total{${host}}`, values: row.ioStalled },
          ],
          alert_rule_test: row.alertTests,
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
