import { expect, test } from 'bun:test';
import { buildStubRepoGH } from './build-stub-repo-gh.ts';
import { buildStubRunner } from './build-stub-runner.ts';

function setupTest() {
  return buildStubRunner(buildStubRepoGH({ bunVersions: { alpha: '1.2.3\n', beta: null } }));
}

test('it lists the repositories of the scenario', async () => {
  const ctx = setupTest();

  const result = await ctx.run([
    'gh',
    'api',
    '--paginate',
    'users/zgeoff/repos?per_page=100',
    '--jq',
    '.[] | select(.archived or .fork | not) | .name',
  ]);

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({ exitCode: 0, stdout: 'alpha\nbeta\n', stderr: '' });
});

test.each([
  { repo: 'alpha', exitCode: 0, stdout: '1.2.3\n', stderr: '' },
  {
    repo: 'beta',
    exitCode: 1,
    stdout:
      '{"message":"Not Found","documentation_url":"https://docs.github.com/rest/repos/contents#get-repository-content","status":"404"}',
    stderr: 'gh: Not Found (HTTP 404)\n',
  },
  {
    repo: 'gamma',
    exitCode: 97,
    stdout: '',
    stderr:
      'unexpected: ["gh","api","repos/zgeoff/gamma/contents/.bun-version","-H","Accept: application/vnd.github.raw"]\n',
  },
])('it answers the .bun-version read of $repo with exit $exitCode', async (row) => {
  const ctx = setupTest();

  const result = await ctx.run([
    'gh',
    'api',
    `repos/zgeoff/${row.repo}/contents/.bun-version`,
    '-H',
    'Accept: application/vnd.github.raw',
  ]);

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({ exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});
