import { expect, test } from 'bun:test';
import { buildViewerAccountArgs } from './build-viewer-account-args.ts';

test.each(['mcp-viewer', 'stu-watch'])(
  'it names the account %s and gives it the Viewer role',
  (name) => {
    expect(buildViewerAccountArgs(name)).toStrictEqual({ name, role: 'Viewer' });
  },
);
