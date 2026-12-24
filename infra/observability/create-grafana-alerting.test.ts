import { expect, onTestFinished, test } from 'bun:test';
import { runtime } from '@pulumi/pulumi';
import { Provider, oss } from '@pulumiverse/grafana';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { yieldEventLoopTurns } from '../src/test-utils/yield-event-loop-turns.ts';
import { alertPathRules } from './alert-path-rules.ts';
import { createGrafanaAlerting } from './create-grafana-alerting.ts';

async function setupTest() {
  const keys = {
    policy: 'grafana:alerting/notificationPolicy:NotificationPolicy::alert-policy',
    dashboard: 'grafana:oss/dashboard:Dashboard::dashboard-security',
    ruleGroup: 'grafana:alerting/ruleGroup:RuleGroup::alert-rules-alert-path',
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
    rules: alertPathRules,
    grafana: new oss.Folder('grafana-chart', { title: 'chart' }, { provider }),
  });

  return { stub, keys };
}

// An older policy could still deliver an alert, so no rule evaluates before the silent one lands.
test('it registers the rule groups only once the silent policy is registered', async () => {
  const ctx = await setupTest();

  await ctx.stub.whenRegistered(ctx.keys.policy);
  await ctx.stub.whenRegistered(ctx.keys.dashboard);

  // without the dependency, the rule group registers within a turn of the policy
  await yieldEventLoopTurns(20);

  const beforePolicy = ctx.stub.registered.includes(ctx.keys.ruleGroup);

  ctx.stub.releaseKey(ctx.keys.policy);

  await ctx.stub.whenRegistered(ctx.keys.ruleGroup);

  expect(beforePolicy).toBe(false);
});
