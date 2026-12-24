import { expect, test } from 'bun:test';
import { pickAliasVerdictForMove } from './pick-alias-verdict-for-move.ts';
import type { AliasVerdict, ImpAnswer } from './types.ts';

test.each<readonly [string, ImpAnswer, AliasVerdict]>([
  ['is moved', { exitCode: 0, timedOut: false, stdout: '', stderr: '' }, { kind: 'ok' }],
  [
    'is an unknown command that exits 2, which an impd with the feature must not answer',
    {
      exitCode: 2,
      timedOut: false,
      stdout: '',
      stderr:
        '{"error":{"kind":"usage","message":"unknown command image alias (see impz --help)"}}\n',
    },
    {
      kind: 'fail',
      reason:
        'impz images alias exited 2: {"error":{"kind":"usage","message":"unknown command image alias (see impz --help)"}}',
    },
  ],
  [
    'is an unknown command that exits 1',
    {
      exitCode: 1,
      timedOut: false,
      stdout: '',
      stderr: '{"error":{"kind":"usage","message":"unknown command image alias"}}\n',
    },
    {
      kind: 'fail',
      reason:
        'impz images alias exited 1: {"error":{"kind":"usage","message":"unknown command image alias"}}',
    },
  ],
  [
    'is an unknown command after a timeout',
    {
      exitCode: 2,
      timedOut: true,
      stdout: '',
      stderr: '{"error":{"kind":"usage","message":"unknown command image alias"}}\n',
    },
    { kind: 'fail', reason: 'impz images alias timed out' },
  ],
  [
    'is a usage error that names no unknown command',
    {
      exitCode: 2,
      timedOut: false,
      stdout: '',
      stderr: '{"error":{"kind":"usage","message":"usage: images alias <alias> <image>"}}\n',
    },
    {
      kind: 'fail',
      reason:
        'impz images alias exited 2: {"error":{"kind":"usage","message":"usage: images alias <alias> <image>"}}',
    },
  ],
  [
    'is a conflict',
    {
      exitCode: 1,
      timedOut: false,
      stdout: '',
      stderr: '{"error":{"kind":"refused","code":"CONFLICT","message":"alias is reserved"}}\n',
    },
    {
      kind: 'fail',
      reason:
        'impz images alias exited 1: {"error":{"kind":"refused","code":"CONFLICT","message":"alias is reserved"}}',
    },
  ],
])('it reads a move that %s', (_title, move, expected) => {
  expect(pickAliasVerdictForMove(move)).toStrictEqual(expected);
});
