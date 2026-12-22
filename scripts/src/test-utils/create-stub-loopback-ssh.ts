import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

// An ssh stand-in that hands only a loopback call to the system's ssh, which reads no config, so a
// test reaches a real refused connection: exit 255 and "ssh: connect to host … port …: Connection
// refused\r\n" from OpenSSH 9.6p1 and 10.5p1. Every other call exits 97.
export function createStubLoopbackSsh(directory: string): StubBin {
  const ssh = Bun.which('ssh', { PATH: '/usr/local/bin:/usr/bin:/bin' });

  if (ssh === null) {
    throw new Error('ssh is not on the system path');
  }

  const script = [
    '#!/bin/bash',
    'refuse() { echo "unexpected: $*" >&2; exit 97; }',
    '[ "$1 $2" = "-o BatchMode=yes" ] || refuse "$@"',
    String.raw`[[ "$3" =~ ^ssh://[a-z]+@127\.0\.0\.1:[0-9]+$ ]] || refuse "$@"`,

    // OpenSSH still reads an argument after the destination that starts with - as an option
    'position=0',
    'for arg in "$@"; do position=$((position + 1)); [ "$position" -le 3 ] || [[ "$arg" != -* ]] || refuse "$@"; done',
    `exec ${toShellArg(ssh)} -F /dev/null "$@"`,
    '',
  ].join('\n');

  return createStubBin(directory, 'ssh', { script });
}
