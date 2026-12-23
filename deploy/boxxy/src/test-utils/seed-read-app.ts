import type { FakeGitHub } from '@zgeoff/testing/github';
import { stubReadApp } from './stub-read-app.ts';

export interface ReadAppSeed {
  // the strings GitHub mints, in order, before ones of its own
  readonly tokens?: readonly string[];
}

// The stand-in read App, installed on every repo of acme with the permissions that the install's
// tokens ask for.
export function seedReadApp(github: FakeGitHub, seed: ReadAppSeed = {}): void {
  const app = github.apps.seed({
    clientID: stubReadApp.clientID,
    privateKey: stubReadApp.privateKeyPEM,
  });

  github.installations.seed({
    id: Number(stubReadApp.installationID),
    appID: app.id,
    account: 'acme',
    repos: 'all',
    permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
    ...seed,
  });
}
