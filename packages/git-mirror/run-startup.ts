import { rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatCause } from './format-cause.ts';
import { listMirrors } from './list-mirrors.ts';
import { readDirectoryEntries } from './read-directory-entries.ts';
import { refreshMirrorSize } from './refresh-mirror-size.ts';
import { removeMirror, sumSizes } from './remove-mirror.ts';
import { STAGING_PREFIX } from './run-background-clone.ts';
import type { MirrorContext, RepoName } from './types.ts';

// Removes the staging directories that an earlier run left, repairs each mirror that a stop left
// half published, and measures each mirror. A mirror with no recorded repo ID goes, because nothing
// says which repo it came from, and one without its export marker gets the marker back.
export async function runStartup(context: MirrorContext): Promise<void> {
  // A mirrors' directory that can't be read fails the start: with no scan, no mirror is checked for a
  // repo ID, and the total size limit counts nothing. systemd starts the service again until it can.
  const entries = await readDirectoryEntries(context.config.directory);

  await Promise.all(
    entries
      .filter((entry) => entry.name.startsWith(STAGING_PREFIX))
      .map((entry) =>
        rm(join(context.config.directory, entry.name), { recursive: true, force: true }),
      ),
  );

  const mirrors = await listMirrors(context.config.directory, context.log);

  for (const repo of mirrors) {
    await tryRepairMirror(context, repo);
  }

  await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));
}

async function tryRepairMirror(context: MirrorContext, repo: RepoName): Promise<void> {
  try {
    await repairMirror(context, repo);
  } catch (error) {
    context.log(`git-mirror: skipped a mirror: ${repo.path}: ${formatCause(error)}`);
  }
}

async function repairMirror(context: MirrorContext, repo: RepoName): Promise<void> {
  if (context.state.findRepoID(repo.path) === undefined) {
    await removeMirror(context, repo, 'no repo ID was recorded for it');

    return;
  }

  const marker = join(context.config.directory, repo.path, 'git-daemon-export-ok');

  if ((await stat(marker).catch(() => null)) === null) {
    await writeFile(marker, '', { mode: 0o644 });
  }

  await refreshMirrorSize(context, repo);
}
