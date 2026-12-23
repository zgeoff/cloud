import type { InstallationRecord } from '@zgeoff/testing/github';
import { github } from './network.ts';
import { stubApp, stubAppKeyPEM } from './stub-app.ts';

// The stand-in App, installed on these private repos of one account and no other, with the
// permissions that the preview runbook asks the owner to grant.
export function seedAppInstallation(repos: readonly string[]): InstallationRecord {
  const app = github.apps.seed({
    clientID: stubApp.clientID,
    slug: 'acme-previews',
    privateKey: stubAppKeyPEM,
  });

  for (const fullName of repos) {
    github.repos.seed({ fullName, private: true, files: { 'README.md': '# seedlings\n' } });
  }

  return github.installations.seed({
    appID: app.id,
    repos,
    permissions: { contents: 'read', pull_requests: 'write' },
  });
}
