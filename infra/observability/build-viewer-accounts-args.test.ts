import { expect, test } from 'bun:test';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

test('it keeps the name mcp-viewer, so the MCP client keeps its account and token, and adds a stu-watch Viewer account', () => {
  expect(buildViewerAccountsArgs()).toStrictEqual([
    { name: 'mcp-viewer', role: 'Viewer' },
    { name: 'stu-watch', role: 'Viewer' },
  ]);
});
