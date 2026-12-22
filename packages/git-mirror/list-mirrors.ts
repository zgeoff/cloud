import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MIRROR_SUFFIX, buildRepoName } from './parse-repo-url.ts';
import type { RepoName } from './types.ts';

// the mirrors under github.com/<owner>/<repo>.git; a symlink is no mirror, and neither is a folder
// whose name is not the lower-case name that the service gives a mirror
export async function listMirrors(directory: string): Promise<RepoName[]> {
  const owners = await readEntries(join(directory, 'github.com'));

  const perOwner = await Promise.all(
    owners
      .filter((owner) => owner.isDirectory())
      .map(async (owner) => {
        const repos = await readEntries(join(directory, 'github.com', owner.name));

        return repos
          .filter((repo) => repo.isDirectory() && repo.name.endsWith(MIRROR_SUFFIX))
          .map((repo) => {
            const name = buildRepoName(owner.name, repo.name.slice(0, -MIRROR_SUFFIX.length));

            return name?.path === `github.com/${owner.name}/${repo.name}` ? name : null;
          });
      }),
  );

  return perOwner.flat().filter((repo) => repo !== null);
}

// a folder that isn't there holds nothing, as before the first clone; any other failure is the
// caller's to report
async function readEntries(path: string): Promise<Dirent[]> {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}
