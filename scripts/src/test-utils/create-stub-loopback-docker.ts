import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

// A docker stand-in that hands a run, image inspect or pull call to the system's docker, only when
// DOCKER_HOST is a socket right inside the test's folder, so a pull asks a real missing daemon and
// no registry. Every other call exits 97.
export function createStubLoopbackDocker(directory: string, socketDirectory: string): StubBin {
  const docker = Bun.which('docker', { PATH: '/usr/local/bin:/usr/bin:/bin' });

  if (docker === null) {
    throw new Error('docker is not on the system path');
  }

  const script = [
    '#!/bin/bash',
    'refuse() { echo "unexpected: docker $* (DOCKER_HOST=$DOCKER_HOST)" >&2; exit 97; }',

    // a --host or --context before the subcommand would reach another daemon
    '[[ "$1" == run || "$1" == pull || ( "$1" == image && "$2" == inspect ) ]] || refuse "$@"',
    `prefix=${toShellArg(`unix://${socketDirectory}/`)}`,
    '[[ "$DOCKER_HOST" == "$prefix"* ]] || refuse "$@"',

    // a name with no slash cannot climb out of the folder
    `name="\${DOCKER_HOST#"$prefix"}"`,
    `[[ -n "$name" && "$name" != */* && "$name" != .. && ! -L "\${DOCKER_HOST#unix://}" ]] || refuse "$@"`,
    `exec ${toShellArg(docker)} "$@"`,
    '',
  ].join('\n');

  return createStubBin(directory, 'docker', { script });
}
