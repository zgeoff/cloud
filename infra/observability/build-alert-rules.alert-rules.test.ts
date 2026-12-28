import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildAlertRules } from './build-alert-rules.ts';

// promtool tests the built rules against series shaped like the ones they read. Each case compares
// promtool's whole output and exit status.
async function setupTest() {
  const temp = createTempDir('build-alert-rules-');
  const config = join(temp.path, 'config');

  await mkdir(config);

  return { tempDirectory: temp.path, config };
}

// Both probes run against the same endpoint. Only the status probe fails on degraded.
test.each([
  {
    behaviour: 'fires NixieUnavailable when the availability probe fails',
    target: 'nixie-availability',
    alert: 'NixieUnavailable',
    probeSuccess: 0,
    alerts: [
      {
        exp_labels: { severity: 'critical', target: 'nixie-availability' },
        exp_annotations: {
          summary: 'nixie at http://nixie.example.invalid/health/ready is unready or unreachable.',
        },
      },
    ],
  },
  {
    behaviour: 'keeps NixieUnavailable quiet when the service is available',
    target: 'nixie-availability',
    alert: 'NixieUnavailable',
    probeSuccess: 1,
    alerts: [],
  },
  {
    behaviour: 'keeps NixieDegraded quiet during an outage',
    target: 'nixie-status',
    availability: 0,
    alert: 'NixieDegraded',
    probeSuccess: 0,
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
            'nixie at http://nixie.example.invalid/health/ready reports degraded health or the status probe is missing.',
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
    join(ctx.config, 'rules.json'),
    JSON.stringify({
      groups: buildAlertRules({
        nixieReadinessURL: 'http://nixie.example.invalid/health/ready',
      }),
    }),
  );

  await writeFile(
    join(ctx.config, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '30s',
      tests: [
        {
          interval: '30s',
          input_series: [
            ...(row.target === 'nixie-status'
              ? [
                  {
                    series: 'probe_success{target="nixie-availability"}',
                    values: `${row.availability ?? 1}x40`,
                  },
                ]
              : []),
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

// NodeMemoryMajorPagesFaults reads node-exporter's major fault and pressure stall counters, a minute
// apart. The faults rise by 83,000 a minute, about the rate that a wake's 250,000 faults every 3
// minutes averages.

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
                'geoffcloud-ovh takes 1.383k major page faults a second while memory or IO stalls its tasks.',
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
                'geoffcloud-ovh takes 1.383k major page faults a second while memory or IO stalls its tasks.',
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

  await writeFile(join(ctx.config, 'rules.json'), JSON.stringify({ groups: buildAlertRules() }));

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

// NodeMemoryHighUtilization reads node-exporter's memory gauges, here of a 32 GiB host whose pool of
// 7168 pages takes 14 GiB. The chart's rule reads both cases as over 90% used.

test.each([
  {
    behaviour: 'stays silent with 2 GiB available beside the huge page pool',
    available: '2147483648x40',
    alerts: [],
  },
  {
    behaviour: 'fires with 1 GiB available beside the huge page pool',
    available: '1073741824x40',
    alerts: [
      {
        exp_labels: { severity: 'warning', job: 'node-exporter', instance: 'stu-test:9100' },
        exp_annotations: {
          summary: 'geoffcloud-ovh uses 94.44% of its memory outside the huge page pool.',
        },
      },
    ],
  },
])('it $behaviour', async (row) => {
  const ctx = await setupTest();

  await writeFile(join(ctx.config, 'rules.json'), JSON.stringify({ groups: buildAlertRules() }));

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
            { series: `node_memory_MemAvailable_bytes{${host}}`, values: row.available },
            { series: `node_memory_MemTotal_bytes{${host}}`, values: '34359738368x40' },
            { series: `node_memory_HugePages_Total{${host}}`, values: '7168x40' },
            { series: `node_memory_Hugepagesize_bytes{${host}}`, values: '2097152x40' },
          ],
          alert_rule_test: [
            { eval_time: '20m', alertname: 'NodeMemoryHighUtilization', exp_alerts: row.alerts },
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
