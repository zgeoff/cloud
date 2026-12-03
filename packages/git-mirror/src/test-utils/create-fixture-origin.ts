import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FixtureOrigin {
  // the bare repo that url.<path>.insteadOf points an https URL at
  readonly path: string;
  readonly commit: (branch: string, fileName: string) => Promise<string>;
  readonly tag: (name: string) => Promise<void>;

  // a tag of the annotated tag `target`
  readonly tagTag: (name: string, target: string) => Promise<void>;

  // a lightweight tag on the tree of the last commit
  readonly tagTree: (name: string) => Promise<void>;
  readonly removeBranch: (branch: string) => Promise<void>;
  readonly rewindBranch: (branch: string, sha: string) => Promise<void>;
  readonly remove: () => Promise<void>;
}

// A local stand-in for github.com/<owner>/<repo>, under <root>/<owner>/<repo>.
export async function createFixtureOrigin(root: string, fullName: string): Promise<FixtureOrigin> {
  const path = join(root, fullName);

  const work = await mkdtemp(join(tmpdir(), 'git-mirror-work-'));

  await mkdir(path, { recursive: true });
  await runFixtureGit(path, ['init', '--bare', '--initial-branch=main']);
  await runFixtureGit(path, ['config', 'maintenance.auto', 'false']);
  await runFixtureGit(work, ['init', '--initial-branch=main']);
  await runFixtureGit(work, ['config', 'maintenance.auto', 'false']);
  await runFixtureGit(work, ['remote', 'add', 'origin', path]);

  return {
    path,
    commit: async (branch, fileName) => {
      await runFixtureGit(work, ['checkout', '-B', branch]);

      await Bun.write(join(work, fileName), `${fileName}\n`);

      await runFixtureGit(work, ['add', fileName]);
      await runFixtureGit(work, ['commit', '-m', `add ${fileName}`]);
      await runFixtureGit(work, ['push', '--force', 'origin', branch]);

      return runFixtureGit(work, ['rev-parse', 'HEAD']);
    },
    tag: async (name) => {
      await runFixtureGit(work, ['tag', '-a', '-m', name, name]);
      await runFixtureGit(work, ['push', 'origin', name]);
    },
    tagTag: async (name, target) => {
      await runFixtureGit(work, ['tag', '-a', '-m', name, name, target]);
      await runFixtureGit(work, ['push', 'origin', name]);
    },
    tagTree: async (name) => {
      await runFixtureGit(work, ['tag', name, 'HEAD^{tree}']);
      await runFixtureGit(work, ['push', 'origin', name]);
    },
    removeBranch: async (branch) => {
      await runFixtureGit(work, ['push', 'origin', '--delete', branch]);
    },
    rewindBranch: async (branch, sha) => {
      await runFixtureGit(work, ['push', '--force', 'origin', `${sha}:refs/heads/${branch}`]);
    },
    remove: async () => {
      await rm(path, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
    },
  };
}

const GIT_ENVIRONMENT = {
  PATH: process.env['PATH'] ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.org',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.org',
};

async function runFixtureGit(cwd: string, args: readonly string[]): Promise<string> {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    env: GIT_ENVIRONMENT,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${stderr}`);
  }

  return stdout.trim();
}
