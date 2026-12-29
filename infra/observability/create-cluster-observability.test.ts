import { expect, onTestFinished, test } from 'bun:test';
import { Provider } from '@pulumi/kubernetes'; // oxlint-disable-line no-restricted-imports -- the import zones keep observability from the cluster's provider factory, and its port-forward guard matters only on a real cluster, which these mocks never reach
import { isSecret, output, runtime } from '@pulumi/pulumi';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { grafanaRuleCases } from '../src/test-utils/grafana-rule-cases.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createClusterObservability } from './create-cluster-observability.ts';

async function setupTest() {
  const stub = buildStubResourceMocks([], {
    'grafana:oss/serviceAccountToken:ServiceAccountToken::boxxy-alert-feed': {
      key: 'grafana-viewer-key',
    },
  });

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = new Provider('k3s', { kubeconfig: output('kubeconfig-for-tests') });

  return { stub, cluster };
}

test.each([['mcp-viewer'], ['stu-watch'], ['boxxy-alert-feed']])(
  'it gives Grafana the %s account with the Viewer role',
  async (name) => {
    const ctx = await setupTest();

    createClusterObservability(
      ctx.cluster,
      {
        backupWebhookURL: output('https://discord.example/api/webhooks/1/token'),
        grafanaMCPToken: output('glsa_viewer-token-for-tests'),
        grafanaMCPAgentsToken: output('caller-token-for-tests'),
      },
      grafanaRuleCases.inputs,
    );

    const key = `grafana:oss/serviceAccount:ServiceAccount::${name}`;

    await ctx.stub.whenRegistered(key);

    expect(ctx.stub.inputs.get(key)).toMatchObject({ name, role: 'Viewer' });
  },
);

test('it gives the boxxy alert feed the secret token of its own Grafana Viewer account', async () => {
  const ctx = await setupTest();

  const observability = createClusterObservability(
    ctx.cluster,
    {
      backupWebhookURL: output('https://discord.example/api/webhooks/1/token'),
      grafanaMCPToken: output('glsa_viewer-token-for-tests'),
      grafanaMCPAgentsToken: output('caller-token-for-tests'),
    },
    grafanaRuleCases.inputs,
  );

  const alertFeedGrafana = observability.alertFeedGrafana;

  const tokenIsSecret = await isSecret(alertFeedGrafana.token);

  expect({
    url: alertFeedGrafana.url,
    key: await resolveOutput(alertFeedGrafana.token),
    account: ctx.stub.inputs.get(
      'grafana:oss/serviceAccountToken:ServiceAccountToken::boxxy-alert-feed',
    ),
  }).toStrictEqual({
    url: 'http://kube-prometheus-stack-grafana.observability.svc:80',
    key: 'grafana-viewer-key',
    account: { name: 'boxxy-alert-feed', serviceAccountId: 'boxxy-alert-feed-id' },
  });

  expect(tokenIsSecret).toBe(true);
});
