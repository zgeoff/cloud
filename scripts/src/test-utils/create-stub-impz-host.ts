import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubImpzHostOptions {
  // The JSON each listing prints.
  readonly imps?: string;
  readonly builds?: string;

  // What impz prints on stderr when impd refuses the listing, with exit 1 in place of the imps.
  readonly listingRefusal?: string;

  // What the read of each imp's page size prints.
  readonly pages?: string;
}

export interface StubImpzHost {
  // The arguments of each impz call, in order.
  readonly readImpzCalls: () => readonly (readonly string[])[];
}

// Stands in for ssh to root@geoffcloud and for the impz in its imp-host container, and runs the
// remote command as the host's shell does, so a command that chains two impz calls runs for real.
// Every other call exits 97.
export function createStubImpzHost(
  directory: string,
  options: Readonly<StubImpzHostOptions>,
): StubImpzHost {
  const host = join(directory, 'imp-host');

  // the remote command finds podman and impz only in this folder, never on the test machine
  createStubBin(directory, 'ssh', {
    script: [
      '#!/bin/bash',
      '[ "$#" = 4 ] && [ "$1 $2 $3" = "-o BatchMode=yes root@geoffcloud" ] || { echo "unexpected: $*" >&2; exit 97; }',
      `PATH=${toShellArg(host)} exec /bin/bash -c "$4"`,
      '',
    ].join('\n'),
  });

  createStubBin(host, 'podman', {
    script: [
      '#!/bin/bash',
      '[ "$1 $2" = "exec imp-host" ] || { echo "unexpected: $*" >&2; exit 97; }',
      'shift 2',
      `if [[ "$*" == *"cd /var/lib/imp/imps"* ]]; then printf '%s' ${toShellArg(options.pages ?? '')}; exit; fi`,
      'if [ "$1" = sh ]; then shift; exec /bin/sh "$@"; fi',
      'exec "$@"',
      '',
    ].join('\n'),
  });

  createStubBin(host, 'impz', { script: buildImpzScript(options) });

  return {
    readImpzCalls: () =>
      readStubCalls(host)
        .filter((call) => call.name === 'impz')
        .map((call) => call.argv),
  };
}

function buildImpzScript(options: Readonly<StubImpzHostOptions>): string {
  const imps = toShellArg(`${options.imps ?? '[]'}\n`);
  const builds = toShellArg(`${options.builds ?? '[]'}\n`);

  const listing =
    options.listingRefusal === undefined
      ? `printf '%s' ${imps}`
      : `printf '%s' ${toShellArg(options.listingRefusal)} >&2; exit 1`;

  // impz 9.0.0-rc.17 prints the stopped imp, cut here to two fields, and refuses --builders as a
  // usage error, exit 2, in one JSON line on stderr (apps/cli/src/commands/list-command.test.ts and
  // apps/cli/src/main.ts in zgeoff/impz, read 2027-01-02)
  const buildersRefusal = toShellArg(
    `${JSON.stringify({ error: { kind: 'usage', message: 'unknown flag --builders for list (see --help)' } })}\n`,
  );

  return [
    '#!/bin/bash',
    'case "$*" in',
    `  "list") ${listing} ;;`,
    `  "list --builders") printf '%s' ${buildersRefusal} >&2; exit 2 ;;`,
    `  "images builds") printf '%s' ${builds} ;;`,
    `  "stop "*) printf '{"name":"%s","state":"stopped"}\\n' "$2" ;;`,
    '  *) echo "unexpected: $*" >&2; exit 97 ;;',
    'esac',
    '',
  ].join('\n');
}
