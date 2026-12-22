import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toShellArg } from '../../to-shell-arg.ts';

// Stands in for git to commit right after it answers `rev-parse origin/main`, a moment no real
// state reaches. It writes "moved" to the clone's nixos/marker, commits it, and logs
// git-moved-head to the folder's calls.jsonl. Every other call goes to the real git unlogged.
export function createStubRacingGit(directory: string, clone: string): void {
  const git = Bun.which('git');

  if (git === null) {
    throw new Error('git is not on PATH');
  }

  const logged = JSON.stringify({ name: 'git-moved-head', argv: [], cwd: '', env: {}, stdin: '' });
  const real = toShellArg(git);

  const script = [
    '#!/bin/bash',
    'export GIT_ALLOW_PROTOCOL=file',
    'if [[ " $* " == *" rev-parse origin/main "* ]]; then',
    `  ${real} "$@" || exit`,
    `  echo moved > ${toShellArg(join(clone, 'nixos', 'marker'))}`,
    `  ${real} -C ${toShellArg(clone)} -c user.name=test -c user.email=test@example.invalid commit -qam moved || exit`,
    `  echo ${toShellArg(logged)} >> ${toShellArg(join(directory, 'calls.jsonl'))}`,
    '  exit 0',
    'fi',
    `exec ${real} "$@"`,
    '',
  ].join('\n');

  mkdirSync(directory, { recursive: true });

  const path = join(directory, 'git');

  writeFileSync(path, script);
  chmodSync(path, 0o755);
}
