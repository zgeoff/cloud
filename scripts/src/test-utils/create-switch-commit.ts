import { writeTreeFiles } from '@zgeoff/testing/fs';
import { runGit } from '@zgeoff/testing/git';
import type { GitEnv } from '@zgeoff/testing/git';

// Writes the files into the repository and commits only them, so the untracked scripts a switch
// test copies there stay untracked. Returns the commit.
export async function createSwitchCommit(
  repository: string,
  env: GitEnv,
  files: Readonly<Record<string, string>>,
): Promise<string> {
  await writeTreeFiles(repository, files);
  await runGit(repository, env, ['add', '--', ...Object.keys(files)]);
  await runGit(repository, env, ['commit', '-q', '-m', 'change the host']);

  const head = await runGit(repository, env, ['rev-parse', 'HEAD']);

  return head.trim();
}
