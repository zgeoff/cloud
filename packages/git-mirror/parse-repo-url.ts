import type { RepoName } from './types.ts';

// Plain ASCII classes and no case-insensitive flag: a flag of that kind folds characters such as
// the long s into their ASCII twins, so the pattern would accept a URL that names no GitHub repo.
const REPO_URL_PATTERN =
  /^(?<scheme>[A-Za-z]{5}):\/\/(?<host>[A-Za-z.]{1,20})\/(?<owner>[\dA-Za-z-]{1,39})\/(?<repo>[\w.-]{1,100}?)(?:\.git)?$/u;

const OWNER_PATTERN = /^[\dA-Za-z-]{1,39}$/u;
const REPO_PATTERN = /^[\w.-]{1,100}$/u;

export function parseRepoURL(url: string): RepoName | null {
  const groups = REPO_URL_PATTERN.exec(url)?.groups;

  if (
    groups?.['scheme']?.toLowerCase() !== 'https' ||
    groups['host']?.toLowerCase() !== 'github.com'
  ) {
    return null;
  }

  return buildRepoName(groups['owner'] ?? '', groups['repo'] ?? '');
}

// The mirror's name from an owner and a repo, as they stand without any `.git` suffix. A repo name
// that still ends in `.git` has no mirror: git daemon would serve that folder for the name without
// the suffix too.
export function buildRepoName(owner: string, repo: string): RepoName | null {
  if (
    !OWNER_PATTERN.test(owner) ||
    !REPO_PATTERN.test(repo) ||
    repo === '.' ||
    repo === '..' ||
    repo.toLowerCase().endsWith('.git')
  ) {
    return null;
  }

  const ownerName = owner.toLowerCase();
  const repoName = repo.toLowerCase();

  return {
    owner: ownerName,
    repo: repoName,
    path: `github.com/${ownerName}/${repoName}`,
  };
}
