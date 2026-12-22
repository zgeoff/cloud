import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from './run-alert-tool.ts';

async function setupTest() {
  const temp = createTempDir('run-alert-tool-');
  const config = join(temp.path, 'config');

  await mkdir(config);

  return { tempDirectory: temp.path, config };
}

test('it prints success and returns 0 for a passing rule test', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'rules.json'),
    '{"groups":[{"name":"case","rules":[{"alert":"CaseDown","expr":"case_up == 0"}]}]}',
  );

  await writeFile(
    join(ctx.config, 'test.json'),
    `{"rule_files":["rules.json"],"tests":[{"interval":"1m","input_series":[{"series":"case_up","values":"0 0"}],
"alert_rule_test":[{"eval_time":"1m","alertname":"CaseDown","exp_alerts":[{"exp_labels":{}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});

test('it returns 1 for a failing rule test', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'rules.json'),
    '{"groups":[{"name":"case","rules":[{"alert":"CaseDown","expr":"case_up == 0"}]}]}',
  );

  await writeFile(
    join(ctx.config, 'test.json'),
    `{"rule_files":["rules.json"],"tests":[{"interval":"1m","input_series":[{"series":"case_up","values":"1 1"}],
"alert_rule_test":[{"eval_time":"1m","alertname":"CaseDown","exp_alerts":[{"exp_labels":{}}]}]}]}`,
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '\n\n',
    stderr: `  FAILED:
    alertname: CaseDown, time: 1m, 
        exp:[
            0:
              Labels:{alertname="CaseDown"}
              Annotations:{}
            ], 
        got:[]
`,
  });
});

test('it returns 1 and names the missing folder, whatever promtool the PATH holds', async () => {
  const ctx = await setupTest();

  const path = join(ctx.tempDirectory, 'path');

  createStubBin(path, 'promtool', { answers: [{ args: [], stdout: 'stub promtool\n' }] });
  updateEnv('PATH', path);
  updateEnv('ALERT_TOOLS_DIR', join(ctx.tempDirectory, 'absent'));

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `runAlertTool: ${ctx.tempDirectory}/absent/bin is missing; run bun scripts/install-alert-tools.ts\n`,
  });
});

test('it returns 1 and names the tool that the folder lacks', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.tempDirectory, 'tools', 'bin'), { recursive: true });

  updateEnv('ALERT_TOOLS_DIR', join(ctx.tempDirectory, 'tools'));

  const result = await runAlertTool({
    tool: 'amtool',
    args: [],
    tempDirectory: ctx.tempDirectory,
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `runAlertTool: ${ctx.tempDirectory}/tools/bin/amtool is missing; run bun scripts/install-alert-tools.ts\n`,
  });
});

test("it gives the tool HOME and TMPDIR in the test's folder and nothing else", async () => {
  const ctx = await setupTest();

  const bin = join(ctx.tempDirectory, 'tools', 'bin');

  await mkdir(bin, { recursive: true });

  // prints the environment the shell started with, before the shell adds its own variables
  await writeFile(join(bin, 'helm'), "#!/bin/sh\n/usr/bin/tr '\\0' '\\n' < /proc/$$/environ\n", {
    mode: 0o755,
  });

  updateEnv('ALERT_TOOLS_DIR', join(ctx.tempDirectory, 'tools'));
  updateEnv('HELM_NAMESPACE', 'from-the-test-process');

  const result = await runAlertTool({ tool: 'helm', args: [], tempDirectory: ctx.tempDirectory });

  expect({
    ...result,
    stdout: result.stdout.split('\n').filter(Boolean).toSorted(),
  }).toStrictEqual({
    exitCode: 0,
    stdout: [`HOME=${ctx.tempDirectory}/home`, `TMPDIR=${ctx.tempDirectory}/tmp`],
    stderr: '',
  });
});
