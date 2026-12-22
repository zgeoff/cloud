import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubBashSshOptions {
  // The one destination it answers.
  readonly host: string;

  // The folder that stands for the host: the command runs from it, with its root folder as HOME.
  readonly hostDirectory: string;

  // The folder that goes first on the host's PATH.
  readonly hostStubDirectory: string;
}

const remoteTools = ['ssh', 'scp', 'sftp', 'rsync', 'tailscale'];

// An ssh stand-in for a host that runs one `bash -c <script> …` command: here, with its own stdin
// and none of the caller's environment or folder. Unless each remote tool on the host's PATH is a
// stand-in and the command names none, the call exits 97, as any other call does.
export function createStubBashSsh(directory: string, options: StubBashSshOptions): StubBin {
  for (const tool of remoteTools) {
    createStubBin(options.hostStubDirectory, tool, { answers: [] });
  }

  const script = [
    '#!/bin/bash',
    'refuse() { echo "unexpected: $*" >&2; exit 97; }',
    `host=${toShellArg(options.host)}`,
    `host_directory=${toShellArg(options.hostDirectory)}`,
    `host_bin=${toShellArg(options.hostStubDirectory)}`,
    '[ "$#" = 4 ] && [ "$1 $2" = "-o BatchMode=yes" ] && [ "$3" = "$host" ] && [[ "$4" == "bash -c "* ]] || refuse "$@"',
    `for tool in ${remoteTools.join(' ')}; do`,

    // the execute bit first: bash versions differ on what command -v returns for a file without it
    '  if [ ! -x "$host_bin/$tool" ] ||',
    '    [ "$(PATH="$host_bin:/usr/bin:/bin" command -v "$tool" || true)" != "$host_bin/$tool" ]; then',
    '    refuse "$tool on the host PATH is not a stand-in in $host_bin"',
    '  fi',
    'done',
    `[[ ! "$4" =~ (^|[^A-Za-z0-9_.-])(${remoteTools.join('|')})([^A-Za-z0-9_-]|$) ]] || refuse "$@"`,
    '[[ "$4" != *"command -p"* ]] || refuse "$@"',
    '/bin/mkdir -p "$host_directory/root"',
    'cd "$host_directory" || exit 97',
    'exec /usr/bin/env -i PATH="$host_bin:/usr/bin:/bin" HOME="$host_directory/root" /bin/bash -c "$4"',
    '',
  ].join('\n');

  return createStubBin(directory, 'ssh', { script });
}
