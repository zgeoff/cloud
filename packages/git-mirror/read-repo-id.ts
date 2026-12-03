import { z } from 'zod';
import type { RepoName } from './types.ts';

type RepoIDResult =
  | { readonly kind: 'found'; readonly id: number; readonly defaultBranch: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unavailable' };

const repoSchema = z.object({ id: z.number(), default_branch: z.string() });

// GitHub's anonymous API: a repo it does not serve without a login reads as missing.
export async function readRepoID(
  apiURL: string,
  repo: RepoName,
  signal?: AbortSignal,
): Promise<RepoIDResult> {
  const limit = AbortSignal.timeout(10_000);

  const response = await fetch(`${apiURL}/repos/${repo.owner}/${repo.repo}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'geoffcloud-git-mirror' },
    signal: signal === undefined ? limit : AbortSignal.any([limit, signal]),
  }).catch(() => null);

  if (response === null) {
    return { kind: 'unavailable' };
  }

  if (response.status === 404 || response.status === 401) {
    return { kind: 'missing' };
  }

  const body: unknown = response.ok ? await response.json().catch(() => null) : null;
  const parsed = repoSchema.safeParse(body);

  return parsed.success
    ? { kind: 'found', id: parsed.data.id, defaultBranch: parsed.data.default_branch }
    : { kind: 'unavailable' };
}
