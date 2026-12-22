// Opens /dev/kvm to every user on a GitHub-hosted runner, as GitHub's changelog of 2024-04-02 says,
// because QEMU, as a nixbld user in the Nix container, otherwise falls back to emulation. It needs
// passwordless sudo. It imports nothing outside Bun: the job installs no packages.

import type { AttachedRunOptions, AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';

export interface OpenKVMOptions {
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const rule = 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\n';

export async function openKVM(options: Readonly<OpenKVMOptions>): Promise<number> {
  const written = await runSudo(options, ['tee', '/etc/udev/rules.d/99-kvm4all.rules'], {
    stdin: Buffer.from(rule),
  });

  if (written !== 0) {
    return written;
  }

  const reloaded = await runSudo(options, ['udevadm', 'control', '--reload-rules']);

  return reloaded === 0 ? runSudo(options, ['udevadm', 'trigger', '--name-match=kvm']) : reloaded;
}

async function runSudo(
  options: Readonly<OpenKVMOptions>,
  command: readonly string[],
  runOptions?: Readonly<AttachedRunOptions>,
) {
  const result = await options.runAttached(['sudo', ...command], runOptions);

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

if (import.meta.main) {
  process.exitCode = await openKVM({
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
