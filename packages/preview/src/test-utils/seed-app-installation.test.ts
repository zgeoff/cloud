import { expect, test } from 'bun:test';
import { github } from './network.ts';
import { seedAppInstallation } from './seed-app-installation.ts';

test('it installs the App on the named private repos with the permissions of the runbook', () => {
  const installation = seedAppInstallation(['acme/greenhouse', 'acme/orchard']);

  expect(installation).toStrictEqual({
    id: expect.toBeNumber(),
    appID: expect.toBeNumber(),
    account: 'acme',
    repos: ['acme/greenhouse', 'acme/orchard'],
    permissions: { contents: 'read', pull_requests: 'write' },
    tokens: [],
  });

  expect(github.repos.list({ private: true }).map((repo) => repo.fullName)).toStrictEqual([
    'acme/greenhouse',
    'acme/orchard',
  ]);
});
