import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildHomeCopyAlertRules } from './build-home-copy-alert-rules.ts';

// promtool tests the rules against series shaped like the textfile metrics that
// nixos/modules/home-copy-sender.sh writes. promtool's clock starts at 0, so a timestamp of 0 is
// as old as the test has run.
async function setupTest() {
  const temp = createTempDir('home-copy-alerts-');
  const config = join(temp.path, 'config');

  await mkdir(config);

  await writeFile(
    join(config, 'rules.json'),
    JSON.stringify({ groups: [{ name: 'home-copy', rules: buildHomeCopyAlertRules() }] }),
  );

  return { tempDirectory: temp.path, config };
}

test('it fires for the one dataset whose copy is over 36 hours old and the one never copied', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"1m","tests":[{"interval":"1m",
"input_series":[
{"series":"home_copy_last_success_timestamp_seconds{dataset=\"host-secrets\"}","values":"0x2400"},
{"series":"home_copy_last_success_timestamp_seconds{dataset=\"cluster-volumes\"}","values":"0+60x2400"}],
"alert_rule_test":[
{"eval_time":"30h","alertname":"HomeCopyStale","exp_alerts":[
{"exp_labels":{"severity":"warning","dataset":"imp-db-backups"},
"exp_annotations":{"summary":"The home server has had no new copy of imp-db-backups for over 36 hours.","description":"Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md."}}]},
{"eval_time":"37h","alertname":"HomeCopyStale","exp_alerts":[
{"exp_labels":{"severity":"warning","dataset":"host-secrets"},
"exp_annotations":{"summary":"The home server has had no new copy of host-secrets for over 36 hours.","description":"Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md."}},
{"exp_labels":{"severity":"warning","dataset":"imp-db-backups"},
"exp_annotations":{"summary":"The home server has had no new copy of imp-db-backups for over 36 hours.","description":"Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it fires for a pool at 0 and a pool not reported, and leaves a healthy one quiet', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"1m","tests":[{"interval":"1m",
"input_series":[
{"series":"home_pool_healthy{pool=\"rpool\"}","values":"1x20"},
{"series":"home_pool_healthy{pool=\"fast\"}","values":"0x20"}],
"alert_rule_test":[{"eval_time":"10m","alertname":"HomePoolUnhealthy","exp_alerts":[
{"exp_labels":{"severity":"warning","pool":"fast"},
"exp_annotations":{"summary":"The home server's pool fast is unhealthy, missing or not reported.","description":"Read zpool status fast on the home server and docs/runbooks/home-copy.md."}},
{"exp_labels":{"severity":"warning","pool":"bulk"},
"exp_annotations":{"summary":"The home server's pool bulk is unhealthy, missing or not reported.","description":"Read zpool status bulk on the home server and docs/runbooks/home-copy.md."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it fires for a run and a database copy that are over 36 hours old', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"1m","tests":[{"interval":"1m",
"input_series":[
{"series":"home_copy_last_run_timestamp_seconds","values":"0x2400"},
{"series":"home_copy_database_last_success_timestamp_seconds","values":"0x2400"}],
"alert_rule_test":[
{"eval_time":"35h","alertname":"HomeCopyNotRunning","exp_alerts":[]},
{"eval_time":"37h","alertname":"HomeCopyNotRunning","exp_alerts":[
{"exp_labels":{"severity":"warning"},
"exp_annotations":{"summary":"The copy to the home server has not run for over 36 hours, so the pool health it reported is old too.","description":"Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md."}}]},
{"eval_time":"35h","alertname":"HomeCopyDatabaseStale","exp_alerts":[]},
{"eval_time":"37h","alertname":"HomeCopyDatabaseStale","exp_alerts":[
{"exp_labels":{"severity":"warning"},
"exp_annotations":{"summary":"The copy to the home server has had no fresh impd database copy for over 36 hours.","description":"Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
