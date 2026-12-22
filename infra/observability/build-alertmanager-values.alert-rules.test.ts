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

test('it routes a critical alert to discord twice, with and without the mention, and a warning once', async () => {
  const ctx = await setupTest();

  const critical = await runAlertTool({
    tool: 'amtool',
    args: [
      'config',
      'routes',
      'test',
      ctx.configFlag,
      'severity=critical',
      'alertname=ImpHostDown',
      'namespace=imp',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  const warning = await runAlertTool({
    tool: 'amtool',
    args: [
      'config',
      'routes',
      'test',
      ctx.configFlag,
      'severity=warning',
      'alertname=NixieDegraded',
      'namespace=nixie',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect(critical).toStrictEqual({ exitCode: 0, stdout: 'discord-critical,discord\n', stderr: '' });
  expect(warning).toStrictEqual({ exitCode: 0, stdout: 'discord\n', stderr: '' });
});

test('it routes the watchdog and the info inhibitor to the null receiver', async () => {
  const ctx = await setupTest();

  const watchdog = await runAlertTool({
    tool: 'amtool',
    args: ['config', 'routes', 'test', ctx.configFlag, 'severity=none', 'alertname=Watchdog'],
    tempDirectory: ctx.tempDirectory,
  });

  const inhibitor = await runAlertTool({
    tool: 'amtool',
    args: ['config', 'routes', 'test', ctx.configFlag, 'severity=none', 'alertname=InfoInhibitor'],
    tempDirectory: ctx.tempDirectory,
  });

  expect(watchdog).toStrictEqual({ exitCode: 0, stdout: 'null\n', stderr: '' });
  expect(inhibitor).toStrictEqual({ exitCode: 0, stdout: 'null\n', stderr: '' });
});

test('it routes each sign in alert to its own receiver, and a critical one beside the discord one', async () => {
  const ctx = await setupTest();

  const invalid = await runAlertTool({
    tool: 'amtool',
    args: [
      'config',
      'routes',
      'test',
      ctx.configFlag,
      'severity=warning',
      'alertname=ATCGatewayInvalidSignInRequests',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  const signedIn = await runAlertTool({
    tool: 'amtool',
    args: [
      'config',
      'routes',
      'test',
      ctx.configFlag,
      'severity=info',
      'alertname=ATCGatewayOwnerSignedIn',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect(invalid).toStrictEqual({ exitCode: 0, stdout: 'discord-sign-in\n', stderr: '' });
  expect(signedIn).toStrictEqual({ exitCode: 0, stdout: 'discord-sign-in\n', stderr: '' });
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

  expect([...result.stdout]).toHaveLength(228);
});
