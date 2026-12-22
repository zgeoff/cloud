import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../run-bash-script.ts';

// The clock prints the second in <temp>/now. The pause records its argument, then moves the clock on
// by one second, so a deadline costs no real time.
async function setupTest() {
  const temp = createTempDir('wait-for-');
  const script = join(temp.path, 'run.sh');
  const stubDirectory = join(temp.path, 'bin');
  const clock = join(temp.path, 'clock');
  const pause = join(temp.path, 'pause');
  const helper = join(import.meta.dir, 'wait-for.sh');

  await mkdir(stubDirectory);
  await writeFile(join(temp.path, 'now'), '0\n');
  await writeFile(join(temp.path, 'pauses'), '');
  await writeFile(clock, '#!/bin/bash\necho "$(< now)"\n', { mode: 0o755 });

  await writeFile(pause, '#!/bin/bash\necho "$1" >> pauses\necho "$(($(< now) + 1))" > now\n', {
    mode: 0o755,
  });

  return {
    tree: temp.path,
    stubDirectory,
    clock,
    pause,
    runScript: async (body: string, env: Readonly<Record<string, string>>) => {
      await writeFile(script, `source "$1"\n${body}`);

      return runBashScript({
        script,
        args: [helper],
        stubDirectory,
        tempDirectory: temp.path,
        commands: [],
        env,
      });
    },
    readPauses: () => Bun.file(join(temp.path, 'pauses')).text(),
  };
}

test('it returns once the command succeeds on a later poll', async () => {
  const ctx = await setupTest();

  const result = await ctx.runScript(
    `poll() { ((++polls >= 3)); }
wait_for 5 'the third poll' poll
echo "status $? after $polls polls"
`,
    { WAIT_FOR_CLOCK: ctx.clock, WAIT_FOR_SLEEP: ctx.pause },
  );

  const pauses = await ctx.readPauses();

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'status 0 after 3 polls\n', stderr: '' });
  expect(pauses).toBe('0.05\n0.05\n');
});

test('it returns without polling again when the command succeeds at once', async () => {
  const ctx = await setupTest();

  const result = await ctx.runScript(
    `poll() { ((++polls)); }
wait_for 5 'the first poll' poll
echo "status $? after $polls polls"
`,
    { WAIT_FOR_CLOCK: ctx.clock, WAIT_FOR_SLEEP: ctx.pause },
  );

  const pauses = await ctx.readPauses();

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'status 0 after 1 polls\n', stderr: '' });
  expect(pauses).toBe('');
});

// each failed poll before the deadline pauses, which moves the clock one second, so the fourth poll
// fails at second 3 and ends the wait
test('it fails with a named message once the deadline passes', async () => {
  const ctx = await setupTest();

  const result = await ctx.runScript(
    `poll() { ((++polls)); return 1; }
wait_for 3 'a condition that never holds' poll
echo "status $? after $polls polls"
`,
    { WAIT_FOR_CLOCK: ctx.clock, WAIT_FOR_SLEEP: ctx.pause },
  );

  const pauses = await ctx.readPauses();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'status 1 after 4 polls\n',
    stderr: 'timed out after 3s waiting for a condition that never holds\n',
  });

  expect(pauses).toBe('0.05\n0.05\n0.05\n');
});

test('it passes the command arguments through unchanged', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.tree, 'a file with spaces'), '');

  const result = await ctx.runScript("wait_for 5 'the file' test -f 'a file with spaces'\n", {
    WAIT_FOR_CLOCK: ctx.clock,
    WAIT_FOR_SLEEP: ctx.pause,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

// Each poll moves SECONDS on by 100, so the third passes the deadline at 250, however many real
// seconds tick meanwhile. The tenth poll ends a wait that never reads SECONDS.
test('it times out on bashs SECONDS when no clock is set', async () => {
  const ctx = await setupTest();

  const result = await ctx.runScript(
    `poll() { SECONDS=$((SECONDS + 100)); ((++polls >= 10)); }
wait_for 250 'a condition that never holds' poll
echo "status $? after $polls polls"
`,
    { WAIT_FOR_SLEEP: ctx.pause },
  );

  const pauses = await ctx.readPauses();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'status 1 after 3 polls\n',
    stderr: 'timed out after 250s waiting for a condition that never holds\n',
  });

  expect(pauses).toBe('0.05\n0.05\n');
});

test('it pauses with the sleep command on PATH when no pause is set', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.stubDirectory, 'sleep'), `#!/bin/bash\nexec '${ctx.pause}' "$@"\n`, {
    mode: 0o755,
  });

  const result = await ctx.runScript(
    `poll() { ((++polls >= 3)); }
wait_for 5 'the third poll' poll
echo "status $? after $polls polls"
`,
    { WAIT_FOR_CLOCK: ctx.clock },
  );

  const pauses = await ctx.readPauses();

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'status 0 after 3 polls\n', stderr: '' });
  expect(pauses).toBe('0.05\n0.05\n');
});
