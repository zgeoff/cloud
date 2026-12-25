import { topology } from '@zgeoff/cloud-topology';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface WaitForK3sAPIOptions {
  readonly run: Runner;
  readonly clock: Pick<Clock, 'sleep'>;

  // geoffcloud's tailnet address, and k3s's API port there
  readonly address: string;
  readonly port: number;
  readonly printErr: (text: string) => void;
}

const tries = 30;
const pauseMs = 2000;

// Waits for k3s's API on geoffcloud to answer, once the apply job has joined the tailnet: a new
// node reaches its peers only once the tailnet has spread its key. Any HTTP answer, a 401
// included, shows the route is open, so curl runs without -f.
export async function waitForK3sAPI(options: Readonly<WaitForK3sAPIOptions>): Promise<number> {
  const url = `https://${options.address}:${options.port}/livez`;

  // -k, because the check sends no credential and must pass before a host switch has put the
  // address in the certificate

  for (let attempt = 0; attempt < tries; attempt += 1) {
    const answered = await options.run(['curl', '-sk', '-o', '/dev/null', '--max-time', '5', url]);

    options.printErr(answered.stderr.toString());

    if (answered.exitCode === 0) {
      return 0;
    }

    await options.clock.sleep(pauseMs);
  }

  options.printErr(
    `k3s's API on geoffcloud, at ${options.address}:${options.port}, did not answer\n`,
  );

  return 1;
}

if (import.meta.main) {
  process.exitCode = await waitForK3sAPI({
    run: runProcess,
    clock: systemClock,
    address: topology.tailnet.nodes.geoffcloud.address,
    port: topology.k3s.apiPort,
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
