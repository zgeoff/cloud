import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// the textfile folder node-exporter reads, and the outcome file that the run writes
async function setupTest() {
  const temp = createTempDir('drift-check-record-');
  const textfile = join(temp.path, 'textfile');
  const outcome = join(temp.path, 'outcome');

  await mkdir(textfile);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'drift-check-record.sh'),
    args: [],
    commands: ['chmod', 'date', 'head', 'mktemp', 'mv', 'rm'],
    env: { TEXTFILE_DIR: textfile, OUTCOME_RECORD_FILE: outcome },
    outcome,
    readRecord: () => readFile(join(textfile, 'drift_check.prom'), 'utf8'),
  };
}

test.each([
  ['none\n', 0, 0],
  ['drift\n', 1, 0],
  ['failed\n', 0, 1],
  ['garbled\n', 0, 1],
])('it records the outcome %j as drift %d and failed %d', async (written, drift, failed) => {
  const ctx = await setupTest();

  await writeFile(ctx.outcome, written);

  const before = Math.floor(Date.now() / 1000);

  const result = await runBashScript(ctx);
  const record = await ctx.readRecord();

  const lastRun = Number(
    /^drift_check_last_run_timestamp_seconds (?<seconds>\d+)$/mu.exec(record)?.groups?.['seconds'],
  );

  expect({ result, record, lastRun, outcomeLeft: existsSync(ctx.outcome) }).toStrictEqual({
    result: { exitCode: 0, stdout: '', stderr: '' },
    record: [
      '# HELP drift_check_last_run_timestamp_seconds When the scheduled drift check last ended.',
      '# TYPE drift_check_last_run_timestamp_seconds gauge',
      `drift_check_last_run_timestamp_seconds ${lastRun}`,
      '# HELP drift_check_drift_found Whether the last drift check found drift in prod.',
      '# TYPE drift_check_drift_found gauge',
      `drift_check_drift_found ${drift}`,
      '# HELP drift_check_failed Whether the last drift check failed before it could tell.',
      '# TYPE drift_check_failed gauge',
      `drift_check_failed ${failed}`,
      '',
    ].join('\n'),
    lastRun: expect.toSatisfy((value: number) => value >= before),
    outcomeLeft: false,
  });
});

test('it records a run that wrote no outcome as failed', async () => {
  const ctx = await setupTest();

  await runBashScript(ctx);

  const record = await ctx.readRecord();

  expect(record).toInclude('drift_check_failed 1\n');
});
