import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// The sudo stand-in runs nothing as root. A denied call answers as sudo 1.9.17p2 did on 2026-10-14
// for `sudo -k true` with no controlling terminal; a hosted runner's sudo needs no password.
function setupTest() {
  const temp = createTempDir('open-kvm-');
  const stubDirectory = join(temp.path, 'bin');

  createStubBin(stubDirectory, 'sudo', {
    script: [
      '#!/bin/sh',
      'if [ -n "$STUB_SUDO_DENIED" ]; then',
      '  echo "sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper" >&2',
      '  echo "sudo: a password is required" >&2',
      '  exit 1',
      'fi',
      'case "$*" in',
      '  "tee /etc/udev/rules.d/99-kvm4all.rules") exec cat ;;',
      '  "udevadm control --reload-rules" | "udevadm trigger --name-match=kvm") ;;',
      '  *) echo "unexpected: $*" >&2; exit 97 ;;',
      'esac',
      '',
    ].join('\n'),
    recordStdin: true,
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'open-kvm.sh'),
    args: [],
    commands: ['cat'],
  };
}

test('it writes the rule then reloads and triggers udev', async () => {
  const ctx = setupTest();

  const result = await runBashScript({ ...ctx, env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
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

  const result = await runBashScript({ ...ctx, env: { STUB_SUDO_DENIED: '1' } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\nsudo: a password is required\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['sudo', 'tee', '/etc/udev/rules.d/99-kvm4all.rules']]);
});
