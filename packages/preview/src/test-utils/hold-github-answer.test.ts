import { expect, test } from 'bun:test';
import { githubAPIURL } from './github-api-url.ts';
import { holdGitHubAnswer } from './hold-github-answer.ts';
import { github } from './network.ts';

test('it holds the answer of the endpoint until its release', async () => {
  github.repos.seed({ fullName: 'acme/greenhouse' });

  const held = holdGitHubAnswer('GET /repos/acme/greenhouse?page=1');
  const answer = fetch(`${githubAPIURL}/repos/acme/greenhouse?page=1`);

  await held.reached;

  // the same path with another search is not held, and its answer comes back first
  const other = await fetch(`${githubAPIURL}/repos/acme/greenhouse?page=2`);

  const whileHeld = Bun.peek.status(answer);

  held.release();

  const response = await answer;

  expect({ whileHeld, statuses: [other.status, response.status] }).toStrictEqual({
    whileHeld: 'pending',
    statuses: [200, 200],
  });
});
