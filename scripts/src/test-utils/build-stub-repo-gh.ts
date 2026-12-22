import type { StubHandler } from './build-stub-runner.ts';

const notFoundBody =
  '{"message":"Not Found","documentation_url":"https://docs.github.com/rest/repos/contents#get-repository-content","status":"404"}';

// The 404's stdout and stderr match gh 2.102.0 (2026-12-22), from
// `gh api repos/zgeoff/cloud/contents/.no-such-file`.
export interface StubRepoGHScenario {
  // each listed repository's .bun-version, with null for a repository that has none
  readonly bunVersions: Readonly<Record<string, string | null>>;
}

export function buildStubRepoGH(scenario: Readonly<StubRepoGHScenario>): StubHandler {
  return (call) => {
    const command = call.argv.join(' ');

    if (
      command ===
      'gh api --paginate users/zgeoff/repos?per_page=100 --jq .[] | select(.archived or .fork | not) | .name'
    ) {
      return {
        stdout: Object.keys(scenario.bunVersions)
          .map((repo) => `${repo}\n`)
          .join(''),
      };
    }

    const repo =
      /^gh api repos\/zgeoff\/(?<repo>[^/]+)\/contents\/\.bun-version -H Accept: application\/vnd\.github\.raw$/u.exec(
        command,
      )?.groups?.['repo'];

    const version = repo === undefined ? undefined : scenario.bunVersions[repo];

    if (version === undefined) {
      return;
    }

    return version === null
      ? { exitCode: 1, stdout: notFoundBody, stderr: 'gh: Not Found (HTTP 404)\n' }
      : { stdout: version };
  };
}
