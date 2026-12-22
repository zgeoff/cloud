import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildAlertRules } from './build-alert-rules.ts';

// promtool tests NixieDefinitionsStale against git-sync's sync counters, shaped as the PodMonitor
// scrapes them from nixie-0's git-sync container.
async function setupTest() {
  const temp = createTempDir('nixie-definitions-alert-');
  const config = join(temp.path, 'config');

  await mkdir(config);

  await writeFile(
    join(config, 'rules.json'),
    JSON.stringify({
      groups: buildAlertRules({
        nixieReadinessURL: 'http://nixie.nixie.svc.cluster.local:8080/health/ready',
      }),
    }),
  );

  return { tempDirectory: temp.path, config };
}

test('it fires within 15 minutes of the last good fetch and names its time', async () => {
  const ctx = await setupTest();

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
