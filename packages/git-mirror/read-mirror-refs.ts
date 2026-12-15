import type { MirrorRef, RunGit } from './types.ts';

export async function readMirrorRefs(runGit: RunGit, mirrorPath: string): Promise<MirrorRef[]> {
  const listed = await runGit([
    '-C',
    mirrorPath,
    'for-each-ref',
    '--format=%(objectname)\t%(refname)\t%(*objectname)',
    'refs/heads',
    'refs/tags',
  ]);

  if (listed.exitCode !== 0) {
    return [];
  }

  return listed.stdout
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [sha = '', name = '', peeled = ''] = line.split('\t');

      return { name, sha, peeled: peeled === '' ? null : peeled };
    });
}
