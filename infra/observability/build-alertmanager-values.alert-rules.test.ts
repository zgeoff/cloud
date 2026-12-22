import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildAlertmanagerValues } from './build-alertmanager-values.ts';
import { renderMentionTemplate } from './render-mention-template.ts';

// The pinned amtool names the receivers that each label set reaches, and renders each receiver's
// title and content with the mention template beside the config. Nothing starts Alertmanager or
// posts to a webhook: the builder's own test pins the timings and the other fields.
async function setupTest() {
  const temp = createTempDir('alertmanager-routes-');
  const webhookFile = join(temp.path, 'webhook-url');
  const mentionTemplateFile = join(temp.path, 'mention.tmpl');
  const configFile = join(temp.path, 'alertmanager.json');

  const alertmanager = buildAlertmanagerValues(
    {
      secretName: 'alertmanager-discord',
      file: webhookFile,
      mentionTemplateFile,
      checksum: 'example-checksum',
    },
    { groupWait: '1s' },
  );

  await writeFile(configFile, JSON.stringify(alertmanager.config));
  await writeFile(mentionTemplateFile, renderMentionTemplate('100000000000000001'));
  await writeFile(webhookFile, 'http://discord.example.invalid/api/webhooks/1234/example-token');

  return {
    tempDirectory: temp.path,
    config: alertmanager.config,
    configFlag: `--config.file=${configFile}`,
  };
}

test.each([
  {
    alert: 'a critical alert to discord twice, with and without the mention',
    labels: ['severity=critical', 'alertname=ImpHostDown', 'namespace=imp'],
    receivers: 'discord-critical,discord',
  },
  {
    alert: 'a warning to discord once',
    labels: ['severity=warning', 'alertname=NixieDegraded', 'namespace=nixie'],
    receivers: 'discord',
  },
  {
    alert: 'the watchdog to the null receiver',
    labels: ['severity=none', 'alertname=Watchdog'],
    receivers: 'null',
  },
  {
    alert: 'the info inhibitor to the null receiver',
    labels: ['severity=none', 'alertname=InfoInhibitor'],
    receivers: 'null',
  },
  {
    alert: 'an invalid sign in alert to its own receiver',
    labels: ['severity=warning', 'alertname=ATCGatewayInvalidSignInRequests'],
    receivers: 'discord-sign-in',
  },
  {
    alert: 'an owner sign in alert to its own receiver',
    labels: ['severity=info', 'alertname=ATCGatewayOwnerSignedIn'],
    receivers: 'discord-sign-in',
  },
])('it routes $alert', async (row) => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'amtool',
    args: ['config', 'routes', 'test', ctx.configFlag, ...row.labels],
    tempDirectory: ctx.tempDirectory,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: `${row.receivers}\n`, stderr: '' });
});

test('it renders the mention of the user in the critical receiver and none in the other', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.tempDirectory, 'data.json'),
    JSON.stringify({
      receiver: 'case',
      status: 'firing',
      alerts: [
        {
          status: 'firing',
          labels: { alertname: 'ImpHostDown', namespace: 'imp' },
          annotations: {},
        },
      ],
      groupLabels: { namespace: 'imp' },
      commonLabels: { alertname: 'ImpHostDown', namespace: 'imp' },
      commonAnnotations: {},
      externalURL: 'http://alertmanager.example.invalid',
    }),
  );

  const result = await runAlertTool({
    tool: 'amtool',
    args: [
      'template',
      'render',
      `--template.glob=${ctx.tempDirectory}/mention.tmpl`,
      `--template.data=${ctx.tempDirectory}/data.json`,
      `--template.text=${ctx.config.receivers[2]?.discord_configs?.[0]?.content}`,
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '<@100000000000000001>', stderr: '' });
  expect(ctx.config.receivers[1]?.discord_configs?.[0]?.content ?? '').toBe('');
});

test('it renders the title of a critical alert from its name and namespace', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.tempDirectory, 'data.json'),
    JSON.stringify({
      receiver: 'case',
      status: 'firing',
      alerts: [
        {
          status: 'firing',
          labels: { alertname: 'ImpHostDown', namespace: 'imp' },
          annotations: {},
        },
      ],
      groupLabels: { namespace: 'imp' },
      commonLabels: { alertname: 'ImpHostDown', namespace: 'imp' },
      commonAnnotations: {},
      externalURL: 'http://alertmanager.example.invalid',
    }),
  );

  const result = await runAlertTool({
    tool: 'amtool',
    args: [
      'template',
      'render',
      `--template.glob=${ctx.tempDirectory}/mention.tmpl`,
      `--template.data=${ctx.tempDirectory}/data.json`,
      `--template.text=${ctx.config.receivers[2]?.discord_configs?.[0]?.title}`,
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '[FIRING:1] ImpHostDown in imp',
    stderr: '',
  });
});

test('it cuts the title of an alert with a long name and namespace within discords 256 runes', async () => {
  const ctx = await setupTest();

  const name = 'é'.repeat(300);
  const namespace = 'n'.repeat(100);

  await writeFile(
    join(ctx.tempDirectory, 'data.json'),
    JSON.stringify({
      receiver: 'case',
      status: 'firing',
      alerts: [{ status: 'firing', labels: { alertname: name, namespace }, annotations: {} }],
      groupLabels: { namespace },
      commonLabels: { alertname: name, namespace },
      commonAnnotations: {},
      externalURL: 'http://alertmanager.example.invalid',
    }),
  );

  const result = await runAlertTool({
    tool: 'amtool',
    args: [
      'template',
      'render',
      `--template.glob=${ctx.tempDirectory}/mention.tmpl`,
      `--template.data=${ctx.tempDirectory}/data.json`,
      `--template.text=${ctx.config.receivers[1]?.discord_configs?.[0]?.title}`,
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `[FIRING:1] ${'é'.repeat(150)} in ${'n'.repeat(63)}`,
    stderr: '',
  });

  expect(result.stdout).toHaveLength(228);
});
