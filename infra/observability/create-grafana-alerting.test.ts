import { expect, onTestFinished, test } from 'bun:test';
import { output, runtime } from '@pulumi/pulumi';
import { Provider, oss } from '@pulumiverse/grafana';
import { topology } from '@zgeoff/cloud-topology';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { yieldEventLoopTurns } from '../src/test-utils/yield-event-loop-turns.ts';
import { buildGrafanaRules } from './build-grafana-rules.ts';
import { createGrafanaAlerting } from './create-grafana-alerting.ts';

async function setupTest() {
  const keys = {
    policy: 'grafana:alerting/notificationPolicy:NotificationPolicy::alert-policy',
    ownerBackup: 'grafana:alerting/contactPoint:ContactPoint::alert-owner-backup',
    dashboard: 'grafana:oss/dashboard:Dashboard::dashboard-security',
    ruleGroups: ['cluster', 'host', 'services', 'security', 'alert-path'].map(
      (folder) => `grafana:alerting/ruleGroup:RuleGroup::alert-rules-${folder}`,
    ),
  };

  // a held registration stands in for a silent policy that Grafana has not applied yet
  const stub = buildStubResourceMocks([keys.policy]);

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const provider = new Provider('grafana', { url: 'http://127.0.0.1:1', auth: 'admin:admin' });

  createGrafanaAlerting({
    provider,
    rules: buildGrafanaRules({
      atcDaemons: [
        { name: 'home-pc', address: `${topology.tailnet.nodes.homePC.address}:8415`, acts: 'none' },
      ],
      nixieReadinessURL: 'http://nixie.example.invalid/health/ready',
    }),
    backupWebhookURL: output('https://discord.example/api/webhooks/1/token'),
    grafana: new oss.Folder('grafana-chart', { title: 'chart' }, { provider }),
  });

  return { stub, keys };
}

// An older policy could still deliver an alert, so no rule evaluates before the silent one lands.
test('it registers every rule group only once the silent policy is registered', async () => {
  const ctx = await setupTest();

  await ctx.stub.whenRegistered(ctx.keys.policy);
  await ctx.stub.whenRegistered(ctx.keys.dashboard);

  // without the dependency, the rule groups register within a turn of the policy
  await yieldEventLoopTurns(20);

  const beforePolicy = ctx.keys.ruleGroups.filter((key) => ctx.stub.registered.includes(key));

  ctx.stub.releaseKey(ctx.keys.policy);

  await Promise.all(ctx.keys.ruleGroups.map((key) => ctx.stub.whenRegistered(key)));

  expect(beforePolicy).toBeEmpty();
});

test('it registers the backup contact point with the webhook, and routes owner alerts and AlertUnclaimed to it', async () => {
  const ctx = await setupTest();

  ctx.stub.releaseKey(ctx.keys.policy);

  await ctx.stub.whenRegistered(ctx.keys.ownerBackup);
  await ctx.stub.whenRegistered(ctx.keys.policy);

  expect({
    ownerBackup: ctx.stub.inputs.get(ctx.keys.ownerBackup),
    policy: ctx.stub.inputs.get(ctx.keys.policy),
  }).toStrictEqual({
    ownerBackup: {
      name: 'owner-backup',
      discords: [
        { url: 'https://discord.example/api/webhooks/1/token', disableResolveMessage: true },
      ],
    },
    policy: {
      contactPoint: 'nowhere',
      groupBies: ['grafana_folder', 'alertname'],
      policies: [
        {
          matchers: [{ label: 'acts', match: '=', value: 'owner' }],
          contactPoint: 'owner-backup',
          groupWait: '30m',
          groupBies: ['...'],
          repeatInterval: '1d',
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=', value: 'AlertUnclaimed' }],
          contactPoint: 'owner-backup',
          groupWait: '0s',
          groupBies: ['...'],
          repeatInterval: '1d',
          continue: false,
        },
        {
          matchers: [{ label: 'alertname', match: '=~', value: '.+' }],
          contactPoint: 'nowhere',
          muteTimings: ['always'],
          continue: false,
        },
      ],
    },
  });
});
