import { buildGitEnvironment } from './build-git-environment.ts';
import { buildNetworkArguments } from './build-network-arguments.ts';
import type { GitResult, GitRunOptions, RemoteRewrite, RunGit } from './types.ts';

interface GitRunnerOptions {
  readonly gitBinary: string;
  readonly pathValue: string;
  readonly homeDirectory: string;
  readonly remoteRewrite?: RemoteRewrite | undefined;
}

// Every command runs with an argument list and the allowlisted environment, never through a shell.
// A command runs in a process group of its own, and a time limit or an abort kills the whole group:
// a helper that keeps the output pipes open would otherwise outlive the command it belongs to.
export function makeGitRunner(options: GitRunnerOptions): RunGit {
  const environment = buildGitEnvironment(options);

  return async (args: readonly string[], runOptions: GitRunOptions = {}): Promise<GitResult> => {
    if (runOptions.signal?.aborted === true) {
      return { exitCode: 137, stdout: '', stderr: '', timedOut: true };
    }

    const fullArgs =
      runOptions.network === true
        ? [...buildNetworkArguments(options.remoteRewrite), ...args]
        : args;

    const child = Bun.spawn([options.gitBinary, ...fullArgs], {
      env: environment,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });

    let timedOut = false;

    const stop = (): void => {
      timedOut = true;

      killGroup(child.pid);
    };

    const timer =
      runOptions.timeoutMs === undefined ? undefined : setTimeout(stop, runOptions.timeoutMs);

    runOptions.signal?.addEventListener('abort', stop, { once: true });

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    clearTimeout(timer);
    runOptions.signal?.removeEventListener('abort', stop);

    return { exitCode, stdout, stderr, timedOut };
  };
}

function killGroup(processID: number): void {
  try {
    process.kill(-processID, 'SIGKILL');
  } catch {
    // the group is gone already
  }
}
