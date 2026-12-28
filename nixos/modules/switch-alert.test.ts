import { expect, test } from 'bun:test';
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// The textfile folder node-exporter reads, the state folder of the host's switch records, and a
// running and a next system for the activation that writes those records. The next system's
// switch-to-configuration fails, as a failed activation's does.
async function setupTest() {
  const temp = createTempDir('switch-alert-');
  const textfile = join(temp.path, 'textfile');
  const state = join(temp.path, 'state');
  const running = join(temp.path, 'store', 'running');
  const next = join(temp.path, 'store', 'next');

  await mkdir(textfile);
  await mkdir(state);
  await mkdir(join(temp.path, 'run'));

  for (const [system, exitCode] of [
    [running, 0],
    [next, 1],
  ] as const) {
    await mkdir(join(system, 'bin'), { recursive: true });

    await writeFile(
      join(system, 'bin', 'switch-to-configuration'),
      `#!/bin/sh\nexit ${exitCode}\n`,
    );

    await chmod(join(system, 'bin', 'switch-to-configuration'), 0o755);
  }

  await symlink(running, join(temp.path, 'current'));

  // nix-env only points the profile here, which the recorder never reads
  createStubBin(join(temp.path, 'activation-bin'), 'nix-env', { answers: [{ args: [] }] });

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'switch-alert.sh'),
    args: [],
    commands: ['chmod', 'date', 'mktemp', 'mv', 'rm'],
    env: { TEXTFILE_DIR: textfile, STATE_DIR: state },
    textfile,
    state,
    readRecord: () => readFile(join(textfile, 'host_switch_failure.prom'), 'utf8'),

    // the host's activation of the next system, which fails, as scripts/switch-geoffcloud.sh starts it
    activate: (commit: string) =>
      runBashScript({
        tempDirectory: temp.path,
        stubDirectory: join(temp.path, 'activation-bin'),
        script: join(import.meta.dir, '..', '..', 'scripts', 'host', 'activate-system.sh'),
        args: [next, commit],
        commands: ['bash', 'cat', 'date', 'dirname', 'flock', 'mkdir', 'readlink', 'rm', 'tail'],
        env: {
          STATE_DIR: state,
          LOCK_FILE: join(temp.path, 'run', 'lock'),
          PROFILE: join(temp.path, 'profile'),
          CURRENT_SYSTEM: join(temp.path, 'current'),
        },
      }),
  };
}

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  "it records the failure with the failed activation's commit and start",
  async () => {
    const ctx = await setupTest();
    const activation = await ctx.activate('bbbb');
    const attempt = await readFile(join(ctx.state, 'attempt'), 'utf8');

    const [startedAtSeconds] = attempt.split(' ');

    const result = await runBashScript(ctx);
    const record = await ctx.readRecord();

    expect({ activation: activation.exitCode, result, record }).toStrictEqual({
      activation: 1,
      result: { exitCode: 0, stdout: '', stderr: '' },
      record: [
        '# HELP host_switch_last_failure_timestamp_seconds When the last host switch activation that failed started.',
        '# TYPE host_switch_last_failure_timestamp_seconds gauge',
        `host_switch_last_failure_timestamp_seconds{commit="bbbb"} ${startedAtSeconds}`,
        '',
      ].join('\n'),
    });
  },
);

test('it records the failure now, with no commit, when no activation recorded an attempt', async () => {
  const ctx = await setupTest();

  const startedAtSeconds = Math.floor(Date.now() / 1000);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  const recordedAtSeconds = Number(
    /^host_switch_last_failure_timestamp_seconds\{commit="none"\} (?<seconds>\d+)$/mu.exec(record)
      ?.groups?.['seconds'],
  );

  expect({ result, recordedAtSeconds }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    recordedAtSeconds: expect.toSatisfy((seconds: number) => seconds >= startedAtSeconds),
  });
});

test('it leaves no temporary file in the textfile or state folder', async () => {
  const ctx = await setupTest();

  await runBashScript(ctx);

  const files = { textfile: await readdir(ctx.textfile), state: await readdir(ctx.state) };

  expect(files).toStrictEqual({ textfile: ['host_switch_failure.prom'], state: [] });
});

test('it fails and says so when the textfile folder is missing', async () => {
  const ctx = await setupTest();

  const missing = join(ctx.tempDirectory, 'missing');

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, TEXTFILE_DIR: missing } });
  const state = await readdir(ctx.state);

  expect({ result, state }).toStrictEqual({
    result: {
      exitCode: 1,
      stdout: '',
      stderr: expect.toSatisfy((text: string) =>
        text.endsWith(`switch-alert: recording the failure in ${missing} failed\n`),
      ),
    },
    state: [],
  });
});
