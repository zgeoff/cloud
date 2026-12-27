import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';

export interface StubImpHostOptions {
  // The branches of a shell `case` on impz's first argument, such as `new|rm) exit 0 ;;`. impz
  // refuses any other command with exit 2, in JSON when it knows `create`, as each release does.
  readonly impz: string;
}

export interface StubImpHost {
  // The arguments of each impz call, in order.
  readonly readImpzCalls: () => readonly string[];
}

// Stands in for ssh to the host and for its imp-host container: a command for imp-host runs in a
// shell here, against a stand-in impz, and nixie's sandbox manifest names one fetch image. The
// clock reads 1700000000. The case names bash, cat and sh in its commands.
export function createStubImpHost(directory: string, options: StubImpHostOptions): StubImpHost {
  const log = join(directory, 'impz-calls');
  const refusal = 'unknown command $1 (see impz --help)';

  const printed = /(?:^|[\s|])create[|)]/u.test(options.impz)
    ? `{\\"error\\":{\\"kind\\":\\"usage\\",\\"message\\":\\"${refusal}\\"}}`
    : `impz: ${refusal}`;

  createStubBin(directory, 'ssh', {
    script: `#!/bin/bash
case "$4" in
  *sandbox-manifest) echo '{"model":"oven/bun:1.5.0-slim@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}' ;;
  *) bash -c "$4" ;;
esac
`,
  });

  createStubBin(directory, 'podman', { script: '#!/bin/sh\nshift 2\nexec "$@"\n' });
  createStubBin(directory, 'date', { script: '#!/bin/sh\necho 1700000000\n' });

  createStubBin(directory, 'impz', {
    script: `#!/bin/sh
echo "$*" >> '${log}'
case "$1" in
  ${options.impz}
  *) echo "${printed}" >&2; exit 2 ;;
esac
`,
  });

  return { readImpzCalls: () => readFileSync(log, 'utf8').trim().split('\n') };
}
