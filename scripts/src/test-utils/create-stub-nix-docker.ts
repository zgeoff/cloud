import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

interface NixAnswer {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

export interface StubNixDockerOptions {
  // The answer to the build; unset: the build exits 97.
  readonly build?: NixAnswer;

  // The answer to the copy; unset: the copy exits 97.
  readonly copy?: NixAnswer;

  // The folder the build copies its /src mount to, so a test reads what the build saw.
  readonly buildSaw: string;

  // A file the build writes "edited" to before it reads /src.
  readonly editDuringBuild?: string;
}

// Stands in for the docker CLI that switch-geoffcloud.sh runs the pinned Nix image with, holding
// that image. nix 2.35.2 in it exits 1 on a failed build or copy, checked 2026-10-08. Every other
// call exits 97.
export function createStubNixDocker(directory: string, options: StubNixDockerOptions): StubBin {
  const edit =
    options.editDuringBuild === undefined
      ? []
      : [`echo edited > ${toShellArg(options.editDuringBuild)}`];

  const script = [
    '#!/bin/bash',
    'case "$*" in',
    '"run "*" build --no-link --print-out-paths "*)',
    `for arg in "$@"; do case "$arg" in *:/src:ro) src="\${arg%:/src:ro}" ;; esac; done`,
    ...edit,
    `/bin/cp -R "$src" ${toShellArg(options.buildSaw)} || exit`,
    ...toAnswerLines(options.build),
    ';;',
    '"run "*" copy --to ssh://"*)',
    ...toAnswerLines(options.copy),
    ';;',

    // a held image's ID, in the form docker 29.8.2 printed it on 2026-12-26
    `"image inspect --format {{.Id}} "*) echo sha256:${'0'.repeat(64)} ;;`,
    '*) echo "unexpected: docker $*" >&2; exit 97 ;;',
    'esac',
    '',
  ].join('\n');

  return createStubBin(directory, 'docker', { script });
}

function toAnswerLines(answer: NixAnswer | undefined): string[] {
  if (answer === undefined) {
    return ['echo "unexpected: docker $*" >&2; exit 97'];
  }

  return [
    `printf '%s' ${toShellArg(answer.stdout ?? '')}`,
    `printf '%s' ${toShellArg(answer.stderr ?? '')} >&2`,
    `exit ${answer.exitCode ?? 0}`,
  ];
}
