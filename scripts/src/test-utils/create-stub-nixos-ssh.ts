import { createStubBin } from '@zgeoff/testing/bin';
import type { StubAnswer, StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';
import { buildMockSwitchCalls } from './build-mock-switch-calls.ts';

type RemoteAnswer = Omit<StubAnswer, 'args'>;

interface NixosSshAnswers {
  // The answers to each remote command, one per call, the last one again after that.
  readonly nixie?: readonly RemoteAnswer[];
  readonly images?: readonly RemoteAnswer[];
  readonly pool?: readonly RemoteAnswer[];

  // The start of a throwaway imp; unset: it works.
  readonly startImp?: readonly RemoteAnswer[];

  // The home server's own: the atc daemon's unit state, the wait for impd, and the top-up of a short
  // pool to the given pages.
  readonly atcDaemon?: readonly RemoteAnswer[];

  // The check of each boot partition, in order; unset: both are mounted.
  readonly mounts?: readonly RemoteAnswer[];
  readonly impdAnswers?: readonly RemoteAnswer[];
  readonly topUpPool?: RemoteAnswer & { readonly pages: number };
  readonly access?: RemoteAnswer;
  readonly readCurrent?: RemoteAnswer;
  readonly listFailedUnits?: RemoteAnswer;
  readonly readRunningManifest?: RemoteAnswer;
  readonly readNewManifest?: RemoteAnswer;
  readonly listImps?: RemoteAnswer;
  readonly readImpPages?: RemoteAnswer;
  readonly stopImps?: readonly string[];

  // The copy of impd's database it answers, named for the commit it switches to.
  readonly copyDatabase?: RemoteAnswer & { readonly commit: string };

  // The activation it answers: the commit, the commit the host must record, and the copy of impd's
  // database the switch took.
  readonly activate?: RemoteAnswer & {
    readonly commit: string;
    readonly expected?: string;
    readonly copy?: string;
  };

  readonly rollBack?: RemoteAnswer & { readonly commit: string };
}

export interface StubNixosSshOptions {
  // The destination it answers; unset: root@100.64.0.7.
  readonly host?: string;

  // The SWITCH_TARGET of the switch; unset: geoffcloud.
  readonly target?: 'geoffcloud' | 'geoffcloud-home';

  // The textfile folder the activation is handed; unset: /var/lib/node-exporter/textfile.
  readonly textfileDir?: string;

  readonly answers: NixosSshAnswers;

  // Points the repository's deployed/host tag at the commit as the activation arrives, as a switch
  // that finished meanwhile would.
  readonly tagMovedAtActivation?: { readonly repository: string; readonly commit: string };
}

// Stands in for ssh to the NixOS host that switch-geoffcloud.sh switches. It answers only the
// remote commands the test names, records each call with its stdin, and exits 97 on any other.
export function createStubNixosSsh(directory: string, options: StubNixosSshOptions): StubBin {
  const calls = buildMockSwitchCalls({
    host: options.host ?? 'root@100.64.0.7',
    home: '',
    nixImage: '',
    ...(options.target === undefined ? {} : { target: options.target }),
    ...(options.textfileDir === undefined ? {} : { textfileDir: options.textfileDir }),
  });

  const answers = buildAnswers(options.answers, calls);
  const moved = options.tagMovedAtActivation;

  if (moved === undefined) {
    return createStubBin(directory, 'ssh', { answers, recordStdin: true });
  }

  const git = Bun.which('git');

  if (git === null) {
    throw new Error('git is not on PATH');
  }

  // a second stand-in gives the answers, and logs to its own folder, so the case's log holds each
  // call once
  const answering = createStubBin(`${directory}/ssh-answers`, 'ssh', { answers });

  const script = [
    '#!/bin/bash',
    `${toShellArg(answering.path)} "$@"`,
    'status=$?',
    `if [[ "$status" != 97 && "$4" == *" activate-system "* ]]; then ${toShellArg(git)} --git-dir=${toShellArg(moved.repository)} update-ref refs/tags/deployed/host ${toShellArg(moved.commit)} || exit; fi`,
    'exit "$status"',
    '',
  ].join('\n');

  return createStubBin(directory, 'ssh', { script });
}

function buildAnswers(
  given: NixosSshAnswers,
  calls: ReturnType<typeof buildMockSwitchCalls>,
): StubAnswer[] {
  const stopImps = given.stopImps ?? [];

  return [
    ...buildCommandAnswers(calls.nixie, given.nixie ?? []),
    ...buildCommandAnswers(calls.images, given.images ?? []),
    ...buildCommandAnswers(calls.pool, given.pool ?? []),
    ...buildCommandAnswers(calls.manifest, [
      {
        stdout:
          '{"model":"oven/bun:1.5.0-slim@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}\n',
      },
    ]),
    ...buildCommandAnswers(calls.startImp, given.startImp ?? [{}]),
    ...buildCommandAnswers(calls.atcDaemon, given.atcDaemon ?? []),
    ...calls.mounts.flatMap((call, index) =>
      buildCommandAnswers(call, [given.mounts?.[index] ?? {}]),
    ),
    ...buildCommandAnswers(calls.impdAnswers, given.impdAnswers ?? [{}]),
    ...[given.topUpPool].flatMap((answer) =>
      answer === undefined
        ? []
        : buildCommandAnswers(calls.topUpPool(answer.pages), [toRemoteAnswer(answer)]),
    ),
    ...buildCommandAnswers(calls.access, [given.access]),
    ...buildCommandAnswers(calls.readCurrent, [given.readCurrent]),
    ...buildCommandAnswers(calls.listFailedUnits, [given.listFailedUnits]),
    ...buildCommandAnswers(calls.readRunningManifest, [given.readRunningManifest]),
    ...buildCommandAnswers(calls.readNewManifest, [given.readNewManifest]),
    ...buildCommandAnswers(calls.listImps, [given.listImps]),
    ...buildCommandAnswers(calls.readImpPages, [given.readImpPages]),
    ...stopImps.flatMap((name) => buildCommandAnswers(calls.impStop(name), [{}])),
    ...[given.copyDatabase].flatMap((answer) =>
      answer === undefined
        ? []
        : buildCommandAnswers(calls.copyDatabase(answer.commit), [toRemoteAnswer(answer)]),
    ),
    ...[given.activate].flatMap((answer) =>
      answer === undefined
        ? []
        : buildCommandAnswers(calls.activation(answer.commit, answer.expected, answer.copy), [
            toRemoteAnswer(answer),
          ]),
    ),
    ...[given.rollBack].flatMap((answer) =>
      answer === undefined
        ? []
        : buildCommandAnswers(calls.rollback(answer.commit), [toRemoteAnswer(answer)]),
    ),
  ];
}

// one stand-in answer per given answer, for the arguments the call passes to ssh
function buildCommandAnswers(
  call: readonly string[],
  answers: readonly (RemoteAnswer | undefined)[],
): StubAnswer[] {
  return answers.flatMap((answer) =>
    answer === undefined ? [] : [{ ...answer, args: call.slice(1) }],
  );
}

function toRemoteAnswer(answer: RemoteAnswer): RemoteAnswer {
  return {
    ...(answer.stdout === undefined ? {} : { stdout: answer.stdout }),
    ...(answer.stderr === undefined ? {} : { stderr: answer.stderr }),
    ...(answer.exitCode === undefined ? {} : { exitCode: answer.exitCode }),
  };
}
