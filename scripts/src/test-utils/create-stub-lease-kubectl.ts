import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubLeaseKubectlOptions {
  // Holds the Leases, as <namespace>/<name>.json, with the files forbidden and race.json.
  readonly storeDirectory: string;
}

// A kubectl that serves Leases from the store. It runs shell/create-stub-kubectl.sh's stand-in,
// which the NixOS drift check runs too, behind a stand-in that logs each call with the test's others.
export function createStubLeaseKubectl(
  directory: string,
  options: StubLeaseKubectlOptions,
): StubBin {
  const source = join(import.meta.dir, 'shell/create-stub-kubectl.sh');
  const server = join(directory, '.lease-server');
  const script = 'source "$1" && mkdir -p "$2" && create_stub_kubectl "$2" "$3" /dev/null';

  const result = Bun.spawnSync([
    'bash',
    '-c',
    script,
    'bash',
    source,
    server,
    options.storeDirectory,
  ]);

  if (result.exitCode !== 0) {
    throw new Error(`create_stub_kubectl failed: ${result.stderr.toString()}`);
  }

  return createStubBin(directory, 'kubectl', {
    script: `#!/bin/bash\nPATH=/usr/bin:/bin exec ${toShellArg(join(server, 'kubectl'))} "$@"\n`,
  });
}
