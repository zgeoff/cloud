import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

// The system's curl for the alert scripts' post to a loopback webhook, with no .curlrc and no proxy.
// `curl` hands the text of the --config file, which only the script can open, to `loopback-curl`,
// which logs every call and exits 97 on any other.
export function createStubLoopbackCurl(directory: string): StubBin {
  const curl = Bun.which('curl', { PATH: '/usr/local/bin:/usr/bin:/bin' });

  if (curl === null) {
    throw new Error('curl is not on the system path');
  }

  const script = [
    '#!/bin/bash',
    'refuse() { echo "unexpected: curl $*" >&2; exit 97; }',
    '[ "$#" = 7 ] && [ "$1" = -fsS ] && [ "$2" = --config ] && [ "$4" = -H ] && [ "$5" = "Content-Type: application/json" ] && [ "$6" = --data ] && [ "$7" = @- ] || refuse "$@"',
    String.raw`[[ "$3" =~ ^url\ =\ \"http://127\.0\.0\.1:[0-9]+/[^\"[:space:]]*\"$ ]] || refuse "$@"`,

    // -q reads no .curlrc only as the first argument
    `exec ${toShellArg(curl)} -q --noproxy '*' -fsS --config <(printf '%s\\n' "$3") "\${@:4}"`,
    '',
  ].join('\n');

  const recorder = createStubBin(directory, 'loopback-curl', { script });
  const reader = join(directory, 'curl');

  writeFileSync(
    reader,
    [
      '#!/bin/bash',
      'args=("$@")',
      '[ "$2" != --config ] || args[2]="$(/bin/cat "$3")"',
      `exec ${toShellArg(recorder.path)} "\${args[@]}"`,
      '',
    ].join('\n'),
  );

  chmodSync(reader, 0o755);

  return recorder;
}
