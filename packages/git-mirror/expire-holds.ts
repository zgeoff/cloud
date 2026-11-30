import type { MirrorContext } from './types.ts';

const HOLD_NAME_PATTERN = /^refs\/held\/(?<createdAtMs>\d+)-\d+$/u;

// Ends each hold older than the hold time, then collects what nothing reaches any more. The
// caller holds the mirror's lock, so no fetch writes objects that a ref has not yet reached.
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

  for (const hold of expired) {
    await context.runGit(['-C', mirrorPath, 'update-ref', '-d', hold.name]);
  }

  if (expired.length > 0) {
    await context.runGit(['-C', mirrorPath, 'gc', '--quiet', '--prune=now']);
  }
}
