import { rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MirrorContext } from './types.ts';

const HOLD_NAME_PATTERN = /^refs\/held\/(?<createdAtMs>\d+)-\d+$/u;
const COLLECTION_PENDING_FILE = 'collection-pending';

// Ends each hold older than the hold time, then collects what nothing reaches any more. The
// caller holds the mirror's lock. A marker in the mirror outlives a failed collection, so the next
// pass collects again.
export async function expireHolds(context: MirrorContext, mirrorPath: string): Promise<void> {
  const listed = await context.runGit([
    '-C',
    mirrorPath,
    'for-each-ref',
    '--format=%(refname)',
    'refs/held',
  ]);

  const expired = listed.stdout
    .split('\n')
    .map((name) => ({
      name,
      createdAtMs: Number(HOLD_NAME_PATTERN.exec(name)?.groups?.['createdAtMs'] ?? Number.NaN),
    }))
    .filter((hold) => context.now() - hold.createdAtMs >= context.config.limits.holdMs);

  const marker = join(mirrorPath, COLLECTION_PENDING_FILE);

  if (expired.length > 0) {
    await writeFile(marker, '', { mode: 0o644 });
  }

  for (const hold of expired) {
    await context.runGit(['-C', mirrorPath, 'update-ref', '-d', hold.name]);
  }

  if ((await stat(marker).catch(() => null)) === null) {
    return;
  }

  const collected = await context.runGit(['-C', mirrorPath, 'gc', '--quiet', '--prune=now']);

  if (collected.exitCode === 0) {
    await rm(marker, { force: true });
  } else {
    context.log(`git-mirror: the collection failed, it runs again on the next pass: ${mirrorPath}`);
  }
}
