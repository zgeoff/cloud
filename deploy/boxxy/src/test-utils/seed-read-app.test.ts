import { expect, test } from 'bun:test';
import { createFakeGitHub } from '@zgeoff/testing/github';
import { seedReadApp } from './seed-read-app.ts';

test('it installs the read App on every repo of its account with read access', () => {
  const github = createFakeGitHub();

  seedReadApp(github, { tokens: ['ghs_first'] });

  expect(github.installations.list()).toStrictEqual([
    {
      id: 91_234_567,
      appID: expect.any(Number),
      account: 'acme',
      repos: 'all',
      permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
      tokens: ['ghs_first'],
    },
  ]);
});
