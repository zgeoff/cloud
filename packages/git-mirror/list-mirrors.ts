import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { buildRepoName } from './parse-repo-url.ts';
import type { RepoName } from './types.ts';

// the mirrors under github.com/<owner>/<repo>; a symlink is no mirror, and neither is a folder
// whose name is not the lower-case name that the service gives a mirror
export async function listMirrors(directory: string): Promise<RepoName[]> {
  const owners = await readdir(join(directory, 'github.com'), { withFileTypes: true }).catch(
    () => [],
  );

  const perOwner = await Promise.all(
    owners
      .filter((owner) => owner.isDirectory())
      .map(async (owner) => {
        const repos = await readdir(join(directory, 'github.com', owner.name), {
          withFileTypes: true,
        }).catch(() => []);

        return repos
          .filter((repo) => repo.isDirectory())
          .map((repo) => {
            const name = buildRepoName(owner.name, repo.name);

            return name?.path === `github.com/${owner.name}/${repo.name}` ? name : null;
          });
      }),
  );

  return perOwner.flat().filter((repo) => repo !== null);
}
