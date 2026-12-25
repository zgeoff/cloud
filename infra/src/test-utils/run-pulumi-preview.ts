interface PulumiPreviewOptions {
  readonly pulumiPath: string;

  readonly cwd: string;
  readonly env: Record<string, string>;

  // more arguments to pulumi preview
  readonly args?: readonly string[];

  // where the preview's stop goes, so it runs before the caller removes the project directory
  readonly cleanup: Pick<AsyncDisposableStack, 'defer'>;
}

export async function runPulumiPreview(
  options: PulumiPreviewOptions,
): Promise<{ exitCode: number; stdout: string; output: string }> {
  const preview = Bun.spawn(
    [options.pulumiPath, 'preview', '--non-interactive', ...(options.args ?? [])],
    {
      cwd: options.cwd,
      env: options.env,
      stdout: 'pipe',
      stderr: 'pipe',

      // Bun starts a detached child with setsid, so the stop reaches the language host and the
      // provider plugins that Pulumi starts, which outlive a kill of the CLI alone
      detached: true,
    },
  );

  options.cleanup.defer(async () => {
    killGroup(preview.pid);

    await preview.exited;
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(preview.stdout).text(),
    new Response(preview.stderr).text(),
    preview.exited,
  ]);

  return { exitCode, stdout, output: stdout + stderr };
}

function killGroup(group: number): void {
  try {
    process.kill(-group, 'SIGKILL');
  } catch {
    // ESRCH: every process of the group has exited
  }
}
