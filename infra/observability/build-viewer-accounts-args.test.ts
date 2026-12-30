import { expect, test } from 'bun:test';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

test('it gives the MCP server, stu watcher and boxxy alert feed their own Viewer accounts', () => {
  expect(buildViewerAccountsArgs()).toStrictEqual([
    { name: 'mcp-viewer', role: 'Viewer' },
    { name: 'stu-watch', role: 'Viewer' },
    { name: 'boxxy-alert-feed', role: 'Viewer' },
  ]);
});
