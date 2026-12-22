import { waitFor } from '@zgeoff/testing';
import type { WaitForOptions } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';

export type ReadyWait = Pick<WaitForOptions, 'now' | 'sleep' | 'timeoutMs'>;

// Polls /readyz with the public Host until 200, and throws with the last 20 log lines when the
// container stops first or the deadline passes.
export async function waitForReady(name: string, wait: ReadyWait): Promise<void> {
  const timeoutMs = wait.timeoutMs ?? 30_000;

  const probeRunning = async (): Promise<boolean> => {
    const state = await run(['docker', 'inspect', '-f', '{{.State.Running}}', name]);

    return state.stdout === 'true\n';
  };

  const readLogs = async (): Promise<string> => {
    const logs = await run(['sh', '-c', 'docker logs "$1" 2>&1 | tail -20', 'sh', name]);

    return logs.stdout;
  };

  try {
    await waitFor(
      async () => {
        if (!(await probeRunning())) {
          return;
        }

        const published = await run(['docker', 'port', name, '8414/tcp']);

        const port = published.stdout.trim().split(':').at(-1);

        const answer = await run([
          'curl',
          '-q',
          '--noproxy',
          '*',
          '-s',
          '-o',
          '/dev/null',
          '-w',
          '%{http_code}',
          '-H',
          'Host: atc.fixture.invalid',
          `http://127.0.0.1:${port}/readyz`,
        ]);

        if (answer.stdout !== '200') {
          throw new Error(`/readyz answered ${answer.stdout}`);
        }
      },
      { ...wait, timeoutMs, intervalMs: 50 },
    );
  } catch (error) {
    throw new Error(
      `timed out after ${timeoutMs / 1000}s waiting for ${name} to answer /readyz with 200\n${await readLogs()}`,
      { cause: error },
    );
  }

  if (!(await probeRunning())) {
    throw new Error(`${name} stopped before it answered /readyz with 200\n${await readLogs()}`);
  }
}
