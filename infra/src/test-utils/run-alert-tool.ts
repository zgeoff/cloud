import { onTestFinished } from 'bun:test';
import { accessSync, constants, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveAlertToolsDir } from './resolve-alert-tools-dir.ts';

interface AlertToolRun {
  readonly tool: 'amtool' | 'helm' | 'promtool';
  readonly args: readonly string[];

  // The test's own temp folder. HOME and TMPDIR are its home and tmp folders.
  readonly tempDirectory: string;

  // The tool's working directory; unset: the temp folder.
  readonly cwd?: string;
}

interface AlertToolResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

// Runs a pinned alert tool with none of the caller's environment, so no HELM_* or other variable
// changes what it does. It never takes a copy from PATH: a missing tool is a failed run that names
// the install script. Call it inside a test.
export async function runAlertTool(run: AlertToolRun): Promise<AlertToolResult> {
  const bin = join(resolveAlertToolsDir(), 'bin');
  const tool = join(bin, run.tool);

  // a folder is executable too, so one check covers the bin folder and the tool
  const missing = [bin, tool].find((path) => !probeExecutable(path));

  if (missing !== undefined) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `runAlertTool: ${missing} is missing; run bun scripts/install-alert-tools.ts\n`,
    };
  }

  const home = join(run.tempDirectory, 'home');
  const temp = join(run.tempDirectory, 'tmp');

  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });

  const child = Bun.spawn([tool, ...run.args], {
    cwd: run.cwd ?? run.tempDirectory,
    env: { HOME: home, TMPDIR: temp },
    stdout: 'pipe',
    stderr: 'pipe',
  });

  onTestFinished(async () => {
    child.kill('SIGKILL');

    await child.exited;
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  return { exitCode, stdout, stderr };
}

function probeExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}
