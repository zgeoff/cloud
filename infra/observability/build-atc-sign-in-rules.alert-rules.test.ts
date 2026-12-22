import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildATCSignInRules } from './build-atc-sign-in-rules.ts';

// promtool tests the rules against series shaped like the counters of the Alloy pipeline that
// build-atc-security-pipeline.ts builds. That pipeline and the alerts' route don't run here: its own
// test pins the config, and build-alertmanager-values.alert-rules.test.ts tests the route with amtool.
async function setupTest() {
  const temp = createTempDir('atc-sign-in-alerts-');
  const config = join(temp.path, 'config');

  await mkdir(config);
  await writeFile(join(config, 'rules.json'), JSON.stringify({ groups: [buildATCSignInRules()] }));

  return { tempDirectory: temp.path, config };
}

test('it sums a burst of invalid requests into one alert per reason and route with its count', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"authorize_invalid\",method=\"none\",outcome=\"rejected\",reason=\"bad_host\",route=\"/mcp\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 20 140 380 400 400 400 400 400 400"},
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"authorize_invalid\",method=\"none\",outcome=\"rejected\",reason=\"invalid_client\",route=\"/oauth2/authorize\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 0 100 100 100 100 100 100 100 100"}],
"alert_rule_test":[{"eval_time":"7m30s","alertname":"ATCGatewayInvalidSignInRequests","exp_alerts":[
{"exp_labels":{"severity":"warning","reason":"bad_host","route":"/mcp"},
"exp_annotations":{"summary":"The atc gateway rejected 400 invalid request(s), bad_host on /mcp, in the last 5m."}},
{"exp_labels":{"severity":"warning","reason":"invalid_client","route":"/oauth2/authorize"},
"exp_annotations":{"summary":"The atc gateway rejected 100 invalid request(s), invalid_client on /oauth2/authorize, in the last 5m."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it keeps an accepted start and a successful sign in in separate alerts', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"authorize_started\",method=\"none\",outcome=\"accepted\",reason=\"none\",route=\"/oauth2/authorize\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 2 2 2 2 2 2 2 2 2"},
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"owner_auth\",method=\"passkey\",outcome=\"succeeded\",reason=\"none\",route=\"/login\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 0 1 1 1 1 1 1 1 1"}],
"alert_rule_test":[
{"eval_time":"7m30s","alertname":"ATCGatewaySignInStarted","exp_alerts":[
{"exp_labels":{"severity":"notice","route":"/oauth2/authorize"},
"exp_annotations":{"summary":"The atc gateway accepted 2 sign-in start(s) in the last 5m."}}]},
{"eval_time":"7m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[
{"exp_labels":{"severity":"notice","method":"passkey","route":"/login"},
"exp_annotations":{"summary":"The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it fires on the first event of a new series or after alloy restarts and clears a window after the last', async () => {
  const ctx = await setupTest();

  // the sign-in series appears at 1m holding its first event; the consent series drops from 7 to 1
  // when Alloy restarts at 9m, with one consent since
  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"owner_auth\",method=\"passkey\",outcome=\"succeeded\",reason=\"none\",route=\"/login\"}","values":"_ _ 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"},
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"consent\",method=\"none\",outcome=\"allowed\",reason=\"none\",route=\"/consent\"}","values":"7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 1 1 1"}],
"alert_rule_test":[
{"eval_time":"1m","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[
{"exp_labels":{"severity":"notice","method":"passkey","route":"/login"},
"exp_annotations":{"summary":"The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m."}}]},
{"eval_time":"6m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[]},
{"eval_time":"8m","alertname":"ATCGatewayConsentAllowed","exp_alerts":[]},
{"eval_time":"9m30s","alertname":"ATCGatewayConsentAllowed","exp_alerts":[
{"exp_labels":{"severity":"notice"},
"exp_annotations":{"summary":"The owner allowed 1 client consent(s) at the atc gateway in the last 5m."}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it fires on an event after alloy restarts and restores the counter at its old value', async () => {
  const ctx = await setupTest();

  // one sign-in at 1m, whose alert clears; Alloy is down from 10m and starts again at 11m, a new
  // process, and counts one new sign-in, so the counter reads 1 on both sides of the restart
  await writeFile(
    join(ctx.config, 'test.json'),
    String.raw`{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{instance=\"alloy:12345\",kind=\"owner_auth\",method=\"passkey\",outcome=\"succeeded\",reason=\"none\",route=\"/login\"}","values":"_ _ 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 _ _ 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"},
{"series":"process_start_time_seconds{instance=\"alloy:12345\"}","values":"100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 _ _ 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700"}],
"alert_rule_test":[
{"eval_time":"7m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[]},
{"eval_time":"11m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[
{"exp_labels":{"severity":"notice","method":"passkey","route":"/login"},
"exp_annotations":{"summary":"The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m."}}]},
{"eval_time":"17m","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
