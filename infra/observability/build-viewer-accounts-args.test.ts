import { expect, test } from 'bun:test';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

test('it keeps the name mcp-viewer, so the MCP client keeps its account and token, and adds stu-watch and boxxy-alert-feed Viewer accounts', () => {
  expect(buildViewerAccountsArgs()).toStrictEqual([
    { name: 'mcp-viewer', role: 'Viewer' },
    { name: 'stu-watch', role: 'Viewer' },
    { name: 'boxxy-alert-feed', role: 'Viewer' },
  ]);
});
