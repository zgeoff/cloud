import { expect, mock, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { writeDriftCheckOutcome } from './drift-check-outcome.ts';
import { recordDriftCheckOutcome } from './record-drift-check-outcome.ts';

// the textfile folder node-exporter reads, root's staging folder, and the outcome file of the run
async function setupTest() {
  const temp = createTempDir('record-drift-check-outcome-');
  const textfileDirectory = join(temp.path, 'textfile');
  const stagingDirectory = join(temp.path, 'staging');
  const outcomeRecordFile = join(temp.path, 'outcome');

  await mkdir(textfileDirectory);
  await mkdir(stagingDirectory);

  return {
    tempDirectory: temp.path,
    textfileDirectory,
    stagingDirectory,
    outcomeRecordFile,

    // a file the run's writer never makes, as a disk error or a hand edit could leave
    writeGarbledOutcome: () => writeFile(outcomeRecordFile, 'garbled\n'),

    // the record of a run at the fixed time each case records at
    toExpectedRecord: (drift: number, failed: number) =>
      [
        '# HELP drift_check_last_run_timestamp_seconds When the scheduled drift check last ended.',
        '# TYPE drift_check_last_run_timestamp_seconds gauge',
        'drift_check_last_run_timestamp_seconds 1700000000',
        '# HELP drift_check_drift_found Whether the last drift check found drift in prod.',
        '# TYPE drift_check_drift_found gauge',
        `drift_check_drift_found ${drift}`,
        '# HELP drift_check_failed Whether the last drift check failed before it could tell.',
        '# TYPE drift_check_failed gauge',
        `drift_check_failed ${failed}`,
        '',
      ].join('\n'),
    readRecord: () => readFile(join(textfileDirectory, 'drift_check.prom'), 'utf8'),
    record: async (given: { readonly textfileDirectory?: string } = {}) => {
      const printErr = mock<(text: string) => void>();

      const exitCode = await recordDriftCheckOutcome({
        outcomeRecordFile,
        textfileDirectory,
        stagingDirectory,
        nowSeconds: 1_700_000_000,
        printErr,
        ...given,
      });

      return { exitCode, stderr: printErr.mock.calls.map(([text]) => text).join('') };
    },
  };
}

test.each([
  ['none', 0, 0],
  ['drift', 1, 0],
  ['failed', 0, 1],
] as const)(
  'it records the outcome %s that the run wrote as drift %d and failed %d',
  async (outcome, drift, failed) => {
    const ctx = await setupTest();

    await writeDriftCheckOutcome(ctx.outcomeRecordFile, outcome);

    const result = await ctx.record();

    expect({
      result,
      record: await ctx.readRecord(),
      outcomeLeft: existsSync(ctx.outcomeRecordFile),
      textfile: await readdir(ctx.textfileDirectory),
      staging: await readdir(ctx.stagingDirectory),
    }).toStrictEqual({
      result: { exitCode: 0, stderr: `record-drift-check-outcome: recorded ${outcome}\n` },
      record: ctx.toExpectedRecord(drift, failed),
      outcomeLeft: false,
      textfile: ['drift_check.prom'],
      staging: [],
    });
  },
);

test('it records a run that wrote no outcome as failed', async () => {
  const ctx = await setupTest();
  const result = await ctx.record();
  const record = await ctx.readRecord();

  expect({ result, record }).toStrictEqual({
    result: { exitCode: 0, stderr: 'record-drift-check-outcome: recorded failed\n' },
    record: ctx.toExpectedRecord(0, 1),
  });
});

test('it records an outcome file it cannot read as failed', async () => {
  const ctx = await setupTest();

  await ctx.writeGarbledOutcome();

  const result = await ctx.record();
  const record = await ctx.readRecord();

  expect({ result, record }).toStrictEqual({
    result: { exitCode: 0, stderr: 'record-drift-check-outcome: recorded failed\n' },
    record: ctx.toExpectedRecord(0, 1),
  });
});

test('it fails, says so, and keeps the outcome when the textfile folder is missing', async () => {
  const ctx = await setupTest();

  const missing = join(ctx.tempDirectory, 'missing');

  await writeDriftCheckOutcome(ctx.outcomeRecordFile, 'none');

  const result = await ctx.record({ textfileDirectory: missing });

  expect({
    result,
    outcomeLeft: existsSync(ctx.outcomeRecordFile),
    staging: await readdir(ctx.stagingDirectory),
  }).toStrictEqual({
    result: {
      exitCode: 1,
      stderr: expect.toStartWith(
        'record-drift-check-outcome: writing the record failed: ENOENT: no such file or directory',
      ),
    },
    outcomeLeft: true,
    staging: [],
  });
});
