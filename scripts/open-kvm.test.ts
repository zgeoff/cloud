import { expect, mock, test } from 'bun:test';
import { openKVM } from './open-kvm.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';

// The stand-in answers for sudo alone, so nothing runs as root. A denied call answers as sudo
// 1.9.17p2 did on 2026-10-14 for `sudo -k true` with no controlling terminal; a hosted runner's
// sudo needs no password.
function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    printOut,
    printErr,
    open: async (sudo: StubHandler) => {
      const runner = buildStubRunner(sudo);

      const exitCode = await openKVM({ runAttached: runner.run, printOut, printErr });

      return {
        exitCode,
        calls: runner.calls.map((call) => ({ argv: call.argv, stdin: call.stdin })),
      };
    },
  };
}

test('it writes the rule then reloads and triggers udev', async () => {
  const ctx = setupTest();

  // tee copies its stdin to stdout
  const result = await ctx.open((call) => ({ stdout: call.stdin }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\n',
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: ['sudo', 'tee', '/etc/udev/rules.d/99-kvm4all.rules'],
      stdin: 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\n',
    },
    { argv: ['sudo', 'udevadm', 'control', '--reload-rules'], stdin: '' },
    { argv: ['sudo', 'udevadm', 'trigger', '--name-match=kvm'], stdin: '' },
  ]);
});

test('it fails with the sudo error before any udev call when sudo needs a password', async () => {
  const ctx = setupTest();

  const result = await ctx.open(() => ({
    exitCode: 1,
    stderr:
      'sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\nsudo: a password is required\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\nsudo: a password is required\n',
  });

  expect(result.calls.map((call) => call.argv)).toStrictEqual([
    ['sudo', 'tee', '/etc/udev/rules.d/99-kvm4all.rules'],
  ]);
});
