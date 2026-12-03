import type { MirrorRef, RunGit } from './types.ts';

interface RefChange {
  readonly before: readonly MirrorRef[];
  readonly after: readonly MirrorRef[];
}

// A fetch that prunes a ref, or moves it to a commit that is not its descendant, leaves objects
// that nothing reaches. A hold ref under refs/held keeps each such tip for the hold time, which
// the mirror's upkeep ends. The hold refs stay hidden from clients (uploadpack.hideRefs).
export async function writeUnreachableHolds(
  runGit: RunGit,
  mirrorPath: string,
  refs: RefChange,
  nowMs: number,
): Promise<void> {
  const current = new Map(refs.after.map((ref) => [ref.name, ref.sha]));

  const changed = refs.before.filter((ref) => current.get(ref.name) !== ref.sha);

  const held = new Set<string>();

  for (const ref of changed) {
    const containing = await runGit([
      '-C',
      mirrorPath,
      'for-each-ref',
      '--count=1',
      '--contains',
      ref.sha,
      '--format=%(refname)',
      'refs/heads',
      'refs/tags',
    ]);

    if (containing.exitCode !== 0 || containing.stdout.trim() === '') {
      held.add(ref.sha);
    }
  }

  let index = 0;

  for (const sha of held) {
    await runGit(['-C', mirrorPath, 'update-ref', `refs/held/${nowMs}-${index}`, sha]);

    index += 1;
  }
}
