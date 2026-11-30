import type { RepoName } from './types.ts';

const REPO_URL_PATTERN =
  /^https:\/\/github\.com\/(?<owner>[\da-z-]{1,39})\/(?<repo>[\w.-]{1,100}?)(?:\.git)?$/iu;

export function parseRepoURL(url: string): RepoName | null {
  const groups = REPO_URL_PATTERN.exec(url)?.groups;
  const owner = groups?.['owner'];
  const repo = groups?.['repo'];

  if (owner === undefined || repo === undefined || repo === '.' || repo === '..') {
    return null;
  }

  return {
    owner: owner.toLowerCase(),
    repo: repo.toLowerCase(),
    path: `github.com/${owner}/${repo}.git`.toLowerCase(),
  };
}
