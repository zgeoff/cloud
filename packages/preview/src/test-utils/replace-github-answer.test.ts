import { expect, test } from 'bun:test';
import { HttpResponse } from 'msw';
import { githubAPIURL } from './github-api-url.ts';
import { github } from './network.ts';
import { replaceGitHubAnswer } from './replace-github-answer.ts';

test('it answers an accepted request to the endpoint with the built response', async () => {
  github.repos.seed({ fullName: 'acme/greenhouse' });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse',
    build: () => HttpResponse.json({ message: 'Server Error' }, { status: 500 }),
  });

  const response = await fetch(`${githubAPIURL}/repos/acme/greenhouse?page=1`);

  expect(response.status).toBe(500);
});

test.each([
  ['a request that GitHub refuses', '/repos/acme/greenhouse', 'Bearer ghs_unknown', 401],
  ['a request to another path', '/repos/acme/orchard', 'Bearer ghp_fern', 200],
])('it leaves %s with the answer of GitHub', async (_label, path, authorization, status) => {
  github.repos.seed({ fullName: 'acme/greenhouse' });
  github.repos.seed({ fullName: 'acme/orchard' });
  github.tokens.seed({ token: 'ghp_fern', user: 'fern-reviewer' });

  replaceGitHubAnswer({
    method: 'GET',
    path: '/repos/acme/greenhouse',
    build: () => HttpResponse.json({ message: 'Server Error' }, { status: 500 }),
  });

  const response = await fetch(`${githubAPIURL}${path}`, { headers: { authorization } });

  expect(response.status).toBe(status);
});
