import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubImpzHostOptions {
  // The command layout of the host's impz: 8 before impz 9.0.0, 9 from it.
  readonly version: 8 | 9;

  // The JSON each call prints.
  readonly info?: string;
  readonly imps?: string;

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
// remote command as the host's shell does, so a script's fallback between the two command layouts
// runs for real. Every other call exits 97.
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
  const info = toShellArg(`${options.info ?? '{}'}\n`);
  const imps = toShellArg(`${options.imps ?? '[]'}\n`);

  const listing =
    options.listingRefusal === undefined
      ? `printf '%s' ${imps}`
      : `printf '%s' ${toShellArg(options.listingRefusal)} >&2; exit 1`;

  // impz 8 prints JSON only with --json, and has ls where impz 9 has list. impz 9.0.0 refuses
  // --json and ls as usage errors, exit 2, in one JSON line on stderr
  // (apps/cli/src/main.ts and cli/print-failure.ts in zgeoff/impz)
  const jsonRefusal = buildUsageRefusal('unknown flag --json for info (see --help)');
  const lsRefusal = buildUsageRefusal('unknown command ls (see impz --help)');

  const answers =
    options.version === 8
      ? [
          `  "info --json") printf '%s' ${info} ;;`,
          '  "info") echo "version     8.0.0" ;;',
          `  "ls --json --builders") ${listing} ;;`,
          '  "ls --builders") echo "NAME  STATE" ;;',
          '  "list --builders" | "list --help") echo "impz: unknown command list (see impz --help)" >&2; exit 2 ;;',
          '  "stop "*) ;;',
        ]
      : [
          `  "info --json") printf '%s' ${jsonRefusal} >&2; exit 2 ;;`,
          `  "ls --json --builders" | "ls --builders") printf '%s' ${lsRefusal} >&2; exit 2 ;;`,
          `  "info") printf '%s' ${info} ;;`,
          `  "list --builders") ${listing} ;;`,
          '  "list --help") echo "List imps (impz list v9.0.0)" ;;',
          `  "stop "*) echo '{"state":"stopped"}' ;;`,
        ];

  return [
    '#!/bin/bash',
    'case "$*" in',
    ...answers,
    '  *) echo "unexpected: $*" >&2; exit 97 ;;',
    'esac',
    '',
  ].join('\n');
}

function buildUsageRefusal(message: string): string {
  return toShellArg(`${JSON.stringify({ error: { kind: 'usage', message } })}\n`);
}
