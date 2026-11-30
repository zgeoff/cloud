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
export function makeGitRunner(options: GitRunnerOptions): RunGit {
  const environment = buildGitEnvironment(options);

  return async (args: readonly string[], runOptions: GitRunOptions = {}): Promise<GitResult> => {
    const fullArgs =
      runOptions.network === true
        ? [...buildNetworkArguments(options.remoteRewrite), ...args]
        : args;

    const child = Bun.spawn([options.gitBinary, ...fullArgs], {
      env: environment,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      killSignal: 'SIGKILL',
      ...(runOptions.timeoutMs === undefined ? {} : { timeout: runOptions.timeoutMs }),
    });

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    return { exitCode, stdout, stderr, timedOut: child.signalCode !== null };
  };
}
