import { expect, test } from 'bun:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// the textfile folder node-exporter reads, and the state folder of the host's switch records
async function setupTest() {
  const temp = createTempDir('switch-alert-');
  const textfile = join(temp.path, 'textfile');
  const state = join(temp.path, 'state');

  await mkdir(textfile);
  await mkdir(state);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'switch-alert.sh'),
    args: [],
    commands: ['chmod', 'cut', 'date', 'mktemp', 'mv', 'tail'],
    env: { TEXTFILE_DIR: textfile, STATE_DIR: state },
    textfile,
    switches: join(state, 'switches'),
  };
}

test('it records the failure with the last commit the host recorded', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.switches, 'aaaa /nix/store/old\nbbbb /nix/store/new\n');

  const before = Math.floor(Date.now() / 1000);

  const result = await runBashScript(ctx);
  const record = await readFile(join(ctx.textfile, 'host_switch_failure.prom'), 'utf8');

  expect({ result, record }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: expect.toSatisfy(
      (text: string) =>
        text.startsWith(
          '# HELP host_switch_last_failure_timestamp_seconds When a host switch last failed to activate.\n# TYPE host_switch_last_failure_timestamp_seconds gauge\nhost_switch_last_failure_timestamp_seconds{commit="bbbb"} ',
        ) && Number(text.trim().split(' ').at(-1)) >= before,
    ),
  });
});

test('it records the failure with no commit when the host recorded none', async () => {
  const ctx = await setupTest();

  await runBashScript(ctx);

  const record = await readFile(join(ctx.textfile, 'host_switch_failure.prom'), 'utf8');

  expect(record).toInclude('host_switch_last_failure_timestamp_seconds{commit="none"} ');
});

test('it leaves no temporary file in the textfile folder', async () => {
  const ctx = await setupTest();

  await runBashScript(ctx);

  const files = await readdir(ctx.textfile);

  expect(files).toStrictEqual(['host_switch_failure.prom']);
});

test('it fails when the textfile folder is missing', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, TEXTFILE_DIR: join(ctx.tempDirectory, 'missing') },
  });

  expect(result.exitCode).not.toBe(0);
});
