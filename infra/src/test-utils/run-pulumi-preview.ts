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
    },
  );

  options.cleanup.defer(async () => {
    preview.kill();

    await preview.exited;
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(preview.stdout).text(),
    new Response(preview.stderr).text(),
    preview.exited,
  ]);

  return { exitCode, stdout, output: stdout + stderr };
}
