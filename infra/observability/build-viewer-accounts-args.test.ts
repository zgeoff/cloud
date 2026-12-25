import { expect, test } from 'bun:test';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

// mcp-viewer's name is its Pulumi resource name, so a rename would replace the account and revoke
// the MCP client's token
test('it gives the Grafana MCP client and the stu watcher a Viewer account each', () => {
  expect(buildViewerAccountsArgs()).toStrictEqual([
    { name: 'mcp-viewer', role: 'Viewer' },
    { name: 'stu-watch', role: 'Viewer' },
  ]);
});
