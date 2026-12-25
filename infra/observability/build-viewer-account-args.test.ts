import { expect, test } from 'bun:test';
import { buildViewerAccountArgs } from './build-viewer-account-args.ts';

test('it gives the account the name it is passed and the Viewer role', () => {
  expect(buildViewerAccountArgs('stu-watch')).toStrictEqual({ name: 'stu-watch', role: 'Viewer' });
});
