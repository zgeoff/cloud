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

// NixieTurnsFailing and NixieDegraded read the probe_success that build-nixie-probe-values.ts's
// modules measure: a failing or missing turns part is 0 under nixie_turns, and a degraded body is 0
// under nixie_status. Each series holds 20 minutes and is read at 16, past both rules' holds.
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

// NixieDefinitionsStale reads git-sync's sync counters, shaped as the PodMonitor scrapes them from
// nixie-0's git-sync container.

test('it fires within 15 minutes of the last good fetch and names its time', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'rules.json'),
    JSON.stringify({
      groups: buildAlertRules({
        nixieReadinessURL: 'http://nixie.nixie.svc.cluster.local:8080/health/ready',
      }),
    }),
  );

  // one first sync, a no-op sync each minute until 30m, then a failed sync each minute
  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"1m",
"input_series":[
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"success\"}","values":"1x60"},
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"noop\"}","values":"0+1x30 30x30"},
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"error\"}","values":"0x30 1+1x30"}],
"alert_rule_test":[
{"eval_time":"43m","alertname":"NixieDefinitionsStale","exp_alerts":[]},
{"eval_time":"45m","alertname":"NixieDefinitionsStale","exp_alerts":[
{"exp_labels":{"severity":"warning"},
"exp_annotations":{"summary":"nixie's git-sync reports no good fetch of the definitions in the last 10 minutes, so nixie serves the checkout of its last good fetch: 1970-01-01 00:30:00 +0000 UTC."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it stays quiet while git sync fetches each minute between failed fetches', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'rules.json'),
    JSON.stringify({
      groups: buildAlertRules({
        nixieReadinessURL: 'http://nixie.nixie.svc.cluster.local:8080/health/ready',
      }),
    }),
  );

  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"1m",
"input_series":[
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"success\"}","values":"1x60"},
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"noop\"}","values":"0+1x60"},
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"error\"}","values":"0+1x60"}],
"alert_rule_test":[
{"eval_time":"50m","alertname":"NixieDefinitionsStale","exp_alerts":[]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it fires with no last good fetch when git sync reports no fetch', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'rules.json'),
    JSON.stringify({
      groups: buildAlertRules({
        nixieReadinessURL: 'http://nixie.nixie.svc.cluster.local:8080/health/ready',
      }),
    }),
  );

  // git-sync has failed every sync since nixie-0 started, so its counter of good syncs never appears
  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"1m",
"input_series":[
{"series":"git_sync_count_total{namespace=\"nixie\",pod=\"nixie-0\",container=\"git-sync\",status=\"error\"}","values":"1+1x20"}],
"alert_rule_test":[
{"eval_time":"6m","alertname":"NixieDefinitionsStale","exp_alerts":[
{"exp_labels":{"severity":"warning","namespace":"nixie","container":"git-sync"},
"exp_annotations":{"summary":"nixie's git-sync reports no good fetch of the definitions in the last 10 minutes, so nixie serves the checkout of its last good fetch: none in the last day."}}]}]}]}`,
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
