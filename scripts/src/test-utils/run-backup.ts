import { run } from '@zgeoff/testing/process';
import type { RunResult } from '@zgeoff/testing/process';

// The backup image as infra/cluster/build-atc-gateway-backup-pod-spec.ts and
// images/atc-gateway/restore-job.yaml run it, with no read-only root, as neither pod sets one.
// Leading "-" arguments go to `docker run` in pairs. The container is <name>-backup.
export function runBackup(
  name: string,
  image: string,
  ...args: readonly string[]
): Promise<RunResult> {
  let optionCount = 0;

  while (args[optionCount]?.startsWith('-') === true) {
    if (args[optionCount + 1] === undefined) {
      return Promise.resolve({
        exitCode: 2,
        stdout: '',
        stderr: `runBackup: the docker run option ${args[optionCount]} has no value\n`,
      });
    }

    optionCount += 2;
  }

  return run([
    'docker',
    'run',
    '--rm',
    '--name',
    `${name}-backup`,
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
    `${name}-state:/state`,
    '-v',
    `${name}-repo:/repo`,
    '-e',
    'STATE_DIR=/state',
    '-e',
    'RESTIC_REPOSITORY=/repo',
    '-e',
    'RESTIC_PASSWORD=fixture-only',
    ...args.slice(0, optionCount),
    image,
    ...args.slice(optionCount),
  ]);
}
