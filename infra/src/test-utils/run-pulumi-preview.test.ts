import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPulumiPreview } from './run-pulumi-preview.ts';

async function setupTest() {
  const stack = new AsyncDisposableStack();

  onTestFinished(() => stack.disposeAsync());

  const directory = await mkdtemp(join(tmpdir(), 'run-pulumi-preview-'));

  stack.defer(() => rm(directory, { recursive: true, force: true }));

  return { directory, stack };
}

test("it returns the preview's exit code, its stdout, and that followed by its stderr, run in the project directory with the given arguments and environment", async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.directory, 'pulumi'),
    [
      '#!/bin/sh',
      `printf 'argv: %s\\n' "$*"`,
      `printf 'cwd: %s\\n' "$PWD"`,
      `printf 'case: %s\\n' "$CASE_DIR"`,
      'echo refused >&2',
      'exit 3',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const result = await runPulumiPreview({
    pulumiPath: join(ctx.directory, 'pulumi'),
    cwd: ctx.directory,
    env: { CASE_DIR: '/case' },
    args: ['--json'],
    cleanup: ctx.stack,
  });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: `argv: preview --non-interactive --json\ncwd: ${ctx.directory}\ncase: /case\n`,
    output: `argv: preview --non-interactive --json\ncwd: ${ctx.directory}\ncase: /case\nrefused\n`,
  });
});

test('it stops each process that the preview started when the cleanup runs', async () => {
  const ctx = await setupTest();

  const cleanup = new AsyncDisposableStack();

  // a plugin that outlives the CLI, with its streams away from the preview's pipes
  await writeFile(
    join(ctx.directory, 'pulumi'),
    ['#!/bin/sh', 'sleep 300 >/dev/null 2>&1 &', 'echo "$!"', ''].join('\n'),
    { mode: 0o755 },
  );

  const result = await runPulumiPreview({
    pulumiPath: join(ctx.directory, 'pulumi'),
    cwd: ctx.directory,
    env: {},
    cleanup,
  });

  const plugin = Number(result.stdout.trim());

  await cleanup.disposeAsync();

  // a killed process that nothing reaps stays in the table as a zombie, in state Z
  const stat = await readFile(`/proc/${plugin}/stat`, 'utf8').catch(() => '');

  const state =
    stat === '' ? 'gone' : stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);

  expect(state).toBeOneOf(['Z', 'gone']);
});
