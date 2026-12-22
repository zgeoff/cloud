import { run } from '@zgeoff/testing/process';
import type { RunResult } from '@zgeoff/testing/process';

export interface BackupShell {
  readonly name: string;
  readonly image: string;

  // The test's own folder, whose seed folder the shell reads at /seed.
  readonly tree: string;

  // What the shell reads on stdin and runs with errexit.
  readonly script: string;

  // `docker run` options in pairs, after the defaults, so a later one replaces a default.
  readonly options?: readonly string[];

  // What runs the command. A set-up call passes runChecked, so a failed shell fails the test.
  readonly runCommand?: typeof run;
}

// A shell in the backup image as runBackup runs it, with <tree>/seed read-only at /seed. A later
// option replaces a default. The container is <name>-shell.
export function runBackupShell(shell: BackupShell): Promise<RunResult> {
  const options = shell.options ?? [];

  if (options.length % 2 !== 0) {
    return Promise.resolve({
      exitCode: 2,
      stdout: '',
      stderr: `runBackupShell: the docker run option ${options.at(-1)} has no value\n`,
    });
  }

  const runCommand = shell.runCommand ?? run;

  return runCommand(
    [
      'docker',
      'run',
      '--rm',
      '-i',
      '--name',
      `${shell.name}-shell`,
      '--user',
      '65532:65532',
      '--security-opt',
      'no-new-privileges',
      '--cap-drop',
      'ALL',
      '-e',
      'HOME=/tmp',
      '--tmpfs',
      '/tmp',
      '-v',
      `${shell.name}-state:/state`,
      '-v',
      `${shell.name}-repo:/repo`,
      '-v',
      `${shell.tree}/seed:/seed:ro`,
      '-e',
      'RESTIC_REPOSITORY=/repo',
      '-e',
      'RESTIC_PASSWORD=fixture-only',
      ...options,
      '--entrypoint',
      '/bin/sh',
      shell.image,
      '-es',
    ],
    { input: shell.script },
  );
}
