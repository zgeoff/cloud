import { readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { listMirrors } from './list-mirrors.ts';
import { refreshMirrorSize } from './refresh-mirror-size.ts';
import { removeMirror, sumSizes } from './remove-mirror.ts';
import { STAGING_PREFIX } from './run-background-clone.ts';
import type { MirrorContext, RepoName } from './types.ts';

// Removes the staging directories that an earlier run left, repairs each mirror that a stop left
// half published, and measures each mirror. A mirror with no recorded repo ID goes, because nothing
// says which repo it came from, and one without its export marker gets the marker back.
export async function runStartup(context: MirrorContext): Promise<void> {
  const entries = await readdir(context.config.directory).catch(() => []);

  await Promise.all(
    entries
      .filter((name) => name.startsWith(STAGING_PREFIX))
      .map((name) => rm(join(context.config.directory, name), { recursive: true, force: true })),
  );

  const mirrors = await listMirrors(context.config.directory);

  for (const repo of mirrors) {
    await repairMirror(context, repo);
  }

  await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));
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
