import { expect, onTestFinished, test } from 'bun:test';
import { startStubGitHubAPI } from './start-stub-github-api.ts';

function setupTest() {
  const api = startStubGitHubAPI();

  onTestFinished(() => api.stop());

  return { api };
}

test('#startStubGitHubAPI answers a repo it was given with its ID and default branch', async () => {
  const ctx = setupTest();

  ctx.api.setRepo('Example-Org/Widgets', { id: 7, defaultBranch: 'trunk' });

  const response = await fetch(`${ctx.api.url}/repos/example-org/widgets`);
  const body: unknown = await response.json();

  expect(body).toStrictEqual({ id: 7, default_branch: 'trunk' });
});

test('#startStubGitHubAPI answers 404 for a repo it was not given or no longer has', async () => {
  const ctx = setupTest();

  ctx.api.setRepo('example-org/widgets', { id: 7, defaultBranch: 'main' });
  ctx.api.removeRepo('example-org/widgets');

  const response = await fetch(`${ctx.api.url}/repos/example-org/widgets`);

  expect(response.status).toBe(404);
});

test('#startStubGitHubAPI holds each answer back for the delay it was given', async () => {
  const ctx = setupTest();

  ctx.api.setDelay(150);

  const startedMs = performance.now();

  await fetch(`${ctx.api.url}/repos/example-org/widgets`);

  expect(performance.now() - startedMs).toBeGreaterThanOrEqual(140);
});
