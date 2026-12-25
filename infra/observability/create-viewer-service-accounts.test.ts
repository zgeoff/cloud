import { expect, onTestFinished, test } from 'bun:test';
import { runtime } from '@pulumi/pulumi';
import { Provider, oss } from '@pulumiverse/grafana';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { createViewerServiceAccounts } from './create-viewer-service-accounts.ts';

async function setupTest() {
  const stub = buildStubResourceMocks();

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const provider = new Provider('grafana', { url: 'http://127.0.0.1:1', auth: 'admin:admin' });
  const grafana = new oss.Folder('grafana-chart', { title: 'chart' }, { provider });

  createViewerServiceAccounts({ provider, grafana });

  return { stub };
}

// the resource name of mcp-viewer is its Pulumi URN, so a rename would replace the account and
// revoke the MCP client's token
test.each([['mcp-viewer'], ['stu-watch']])(
  'it declares the %s account with the Viewer role',
  async (name) => {
    const ctx = await setupTest();

    const key = `grafana:oss/serviceAccount:ServiceAccount::${name}`;

    await ctx.stub.whenRegistered(key);

    expect(ctx.stub.inputs.get(key)).toMatchObject({ name, role: 'Viewer' });
  },
);
