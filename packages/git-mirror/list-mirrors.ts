import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { formatCause } from './format-cause.ts';
import { MIRROR_SUFFIX, buildRepoName } from './parse-repo-url.ts';
import { readDirectoryEntries } from './read-directory-entries.ts';
import type { MirrorContext, RepoName } from './types.ts';

// The mirrors under github.com/<owner>/<repo>.git; a symlink is no mirror, and neither is a folder
// whose name is not the lower-case name that the service gives a mirror. An owner's folder that
// can't be read is logged and skipped, so it never hides the mirrors of the other owners.
export async function listMirrors(
  directory: string,
  log: MirrorContext['log'],
): Promise<RepoName[]> {
  const owners = await readDirectoryEntries(join(directory, 'github.com'));

  const perOwner = await Promise.all(
    owners
      .filter((owner) => owner.isDirectory())
      .map(async (owner) => {
        const repos = await readOwnerEntries(directory, owner.name, log);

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

async function readOwnerEntries(
  directory: string,
  owner: string,
  log: MirrorContext['log'],
): Promise<Dirent[]> {
  try {
    return await readDirectoryEntries(join(directory, 'github.com', owner));
  } catch (error) {
    log(`git-mirror: skipped the mirrors of ${owner}: ${formatCause(error)}`);

    return [];
  }
}
