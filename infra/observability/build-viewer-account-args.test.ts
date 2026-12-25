import { expect, test } from 'bun:test';
import { buildViewerAccountArgs } from './build-viewer-account-args.ts';

test('it names the account and gives it the Viewer role', () => {
  expect(buildViewerAccountArgs('stu-watch')).toStrictEqual({ name: 'stu-watch', role: 'Viewer' });
});
