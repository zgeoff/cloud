import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { toShellArg } from '../to-shell-arg.ts';

async function setupTest() {
  const temp = createTempDir('activate-system-');
  const stubDirectory = join(temp.path, 'bin');
  const state = join(temp.path, 'state');
  const current = join(temp.path, 'current');
  const running = join(temp.path, 'store', 'running');
  const next = join(temp.path, 'store', 'new');
  const recorder = createStubBin(stubDirectory, 'switch-to-configuration');

  createStubBin(stubDirectory, 'nix-env');

  await mkdir(state);
  await mkdir(join(temp.path, 'run'));

  // each system's own program, which tells the recorder whether it got the lock's descriptor. It
  // probes that itself, because the recorder's runtime passes on no descriptor past stderr
  const program = [
    '#!/bin/bash',
    'if { true >&9; } 2>/dev/null; then lock=kept; else lock=closed; fi',
    `exec ${toShellArg(recorder.path)} "$0" "$lock" "$@"`,
    '',
  ].join('\n');

  for (const system of [running, next]) {
    await mkdir(join(system, 'bin'), { recursive: true });
    await writeFile(join(system, 'bin', 'switch-to-configuration'), program);
    await chmod(join(system, 'bin', 'switch-to-configuration'), 0o755);
  }

  await symlink(running, current);

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'activate-system.sh'),

    // flock stays out: a case that reaches the lock adds it, and skips on a host without it
    commands: ['awk', 'bash', 'mkdir', 'dirname', 'tail', 'cat', 'readlink', 'rm', 'date', 'mv'],
    env: {
      // the invocation that systemd gives the transient unit switch-geoffcloud
      INVOCATION_ID: 'invocation-2',
      STATE_DIR: state,
      LOCK_FILE: join(temp.path, 'run', 'lock'),
      PROFILE: join(temp.path, 'profile'),
      CURRENT_SYSTEM: current,

      // absent unless a case makes it, as on a host whose node-exporter reads no textfile folder
      TEXTFILE_DIR: join(temp.path, 'textfile'),
    },
    textfile: join(temp.path, 'textfile'),
    running,
    next,
    profile: join(temp.path, 'profile'),
    switches: join(state, 'switches'),
    previous: join(state, 'previous'),
    impdCopy: join(state, 'impd-copy'),
    attempts: join(state, 'attempts'),
  };
}

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it activates the system and records the running one as previous when the host records the expected commit',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['nix-env', '-p', ctx.profile, '--set', ctx.next],
      [
        'switch-to-configuration',
        join(ctx.next, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe(`aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);

    const previous = await readFile(ctx.previous, 'utf8');

    expect(previous).toBe(`aaaa ${ctx.running}\n`);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it refuses a system when the host records another commit than the expected one',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\ncccc ${ctx.running}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    expect(result).toStrictEqual({
      exitCode: 70,
      stdout: '',
      stderr: `refused: the host records cccc for its running system ${ctx.running}, but deployed/host held aaaa when this switch started; a newer switch ran, or the tag is stale\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe(`aaaa ${ctx.running}\ncccc ${ctx.running}\n`);
    expect(existsSync(ctx.previous)).toBeFalse();
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it refuses when the host records no commit for its running system',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, '');

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    expect(result).toStrictEqual({
      exitCode: 70,
      stdout: '',
      stderr: `refused: the host records no commit for its running system ${ctx.running}, but deployed/host held aaaa when this switch started; a newer switch ran, or the tag is stale\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe('');
    expect(existsSync(ctx.previous)).toBeFalse();
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it activates with no commit comparison when it gets no expected commit',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\ncccc ${ctx.running}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', ''],
    });

    expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['nix-env', '-p', ctx.profile, '--set', ctx.next],
      [
        'switch-to-configuration',
        join(ctx.next, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);

    const previous = await readFile(ctx.previous, 'utf8');

    expect(previous).toBe(`cccc ${ctx.running}\n`);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  "it records the previous system's commit as unknown when the host records none and no commit is expected",
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, '');

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', ''],
    });

    expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['nix-env', '-p', ctx.profile, '--set', ctx.next],
      [
        'switch-to-configuration',
        join(ctx.next, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);

    const previous = await readFile(ctx.previous, 'utf8');

    expect(previous).toBe(`unknown ${ctx.running}\n`);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it refuses without waiting while another switch holds the lock',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    // flock holds the switch lock while the script runs, as a switch that still runs does
    const wrapper = join(ctx.tempDirectory, 'locked.sh');

    await writeFile(wrapper, 'lock="$1"\nshift\nexec flock "$lock" bash "$@"\n');

    const result = await runBashScript({
      ...ctx,
      script: wrapper,
      args: [ctx.env.LOCK_FILE, ctx.script, ctx.next, 'bbbb', 'aaaa'],
      commands: [...ctx.commands, 'flock'],
    });

    expect(result).toStrictEqual({
      exitCode: 75,
      stdout: '',
      stderr: `refused: another switch holds ${ctx.env.LOCK_FILE}\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe(`aaaa ${ctx.running}\n`);
    expect(existsSync(ctx.previous)).toBeFalse();
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  "it passes the activation's failure status back after it records the commit",
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    createStubBin(ctx.stubDirectory, 'switch-to-configuration', {
      answers: [{ args: [], exitCode: 4 }],
    });

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    expect(result).toStrictEqual({ exitCode: 4, stdout: '', stderr: '' });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['nix-env', '-p', ctx.profile, '--set', ctx.next],
      [
        'switch-to-configuration',
        join(ctx.next, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe(`aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it rolls a failed switch back to the recorded previous system, wherever the running system points',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);
    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);
    await rm(ctx.env.CURRENT_SYSTEM);
    await symlink(ctx.next, ctx.env.CURRENT_SYSTEM);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['nix-env', '-p', ctx.profile, '--set', ctx.running],
      [
        'switch-to-configuration',
        join(ctx.running, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe(`aaaa ${ctx.running}\nbbbb ${ctx.next}\naaaa ${ctx.running}\n`);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined).each([
  { label: 'puts back', exitCode: 0, stderr: '' },
  {
    label: 'fails to put back',
    exitCode: 1,
    stderr: "atc's database was not put back, so check atc-daemon after the rollback\n",
  },
])(
  "it rolls back after the failed system's atc database tool $label a copy from since the activation began",
  async (row) => {
    const ctx = await setupTest();

    const tools = join(ctx.next, 'sw', 'bin');

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);
    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);
    await utimes(ctx.previous, new Date(0), new Date('2026-12-24T09:30:00Z'));

    const tool = createStubBin(ctx.stubDirectory, 'atc-daemon-database', {
      answers: [{ args: [], exitCode: row.exitCode }],
    });

    await mkdir(tools, { recursive: true });
    await symlink(tool.path, join(tools, 'atc-daemon-database'));

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock', 'date'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: row.stderr });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['atc-daemon-database', 'roll-back', '20261224T093000Z'],
      ['nix-env', '-p', ctx.profile, '--set', ctx.running],
      [
        'switch-to-configuration',
        join(ctx.running, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  "it records the copy of impd's database it was given, and drops it in an activation with none",
  async () => {
    const ctx = await setupTest();

    const run = { ...ctx, commands: [...ctx.commands, 'flock'] };

    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    await runBashScript({
      ...run,
      args: [ctx.next, 'bbbb', 'aaaa', '/root/imp-db-backups/pre-bbbb'],
    });

    const recorded = await readFile(ctx.impdCopy, 'utf8');

    await runBashScript({ ...run, args: [ctx.next, 'bbbb', 'aaaa'] });

    expect(recorded).toBe('/root/imp-db-backups/pre-bbbb\n');
    expect(existsSync(ctx.impdCopy)).toBeFalse();
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined).each([
  { label: 'puts back', exitCode: 0, stderr: '' },
  {
    label: 'fails to put back',
    exitCode: 1,
    stderr:
      "impd's database was not put back, so the older impd may stay down; put it back by hand (docs/runbooks/restore-geoff-cloud.md)\n",
  },
])(
  "it rolls back after the failed system's restore tool $label the copy of impd's database that the activation recorded",
  async (row) => {
    const ctx = await setupTest();

    const tools = join(ctx.next, 'sw', 'bin');

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);
    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);
    await writeFile(ctx.impdCopy, '/root/imp-db-backups/pre-bbbb\n');

    const tool = createStubBin(ctx.stubDirectory, 'restore-impd-db', {
      answers: [{ args: [], exitCode: row.exitCode }],
    });

    await mkdir(tools, { recursive: true });
    await symlink(tool.path, join(tools, 'restore-impd-db'));

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: row.stderr });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['restore-impd-db', '--roll-back', '/root/imp-db-backups/pre-bbbb', ctx.running],
      ['nix-env', '-p', ctx.profile, '--set', ctx.running],
      [
        'switch-to-configuration',
        join(ctx.running, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  "it passes the rollback's failure status back after it records the previous system",
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);
    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);

    createStubBin(ctx.stubDirectory, 'switch-to-configuration', {
      answers: [{ args: [], exitCode: 4 }],
    });

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({ exitCode: 4, stdout: '', stderr: '' });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
    ).toStrictEqual([
      ['nix-env', '-p', ctx.profile, '--set', ctx.running],
      [
        'switch-to-configuration',
        join(ctx.running, 'bin', 'switch-to-configuration'),
        'closed',
        'switch',
      ],
    ]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it refuses a rollback when a later switch ran after the failed one',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\ncccc ${ctx.running}\n`);
    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({
      exitCode: 70,
      stdout: '',
      stderr: `refused: the host's last switch is 'cccc ${ctx.running}', not the failed bbbb ${ctx.next}, so a later switch ran\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);

    const switches = await readFile(ctx.switches, 'utf8');

    expect(switches).toBe(`aaaa ${ctx.running}\nbbbb ${ctx.next}\ncccc ${ctx.running}\n`);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it refuses a rollback when the host records no switch',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({
      exitCode: 70,
      stdout: '',
      stderr: `refused: the host's last switch is 'none', not the failed bbbb ${ctx.next}, so a later switch ran\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it fails a rollback when the host records no previous system',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'the host names no previous system to roll back to (none)\n',
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it fails a rollback when the recorded previous system is gone from the store',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);

    const collected = join(ctx.tempDirectory, 'store', 'collected');

    await writeFile(ctx.previous, `aaaa ${collected}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: ['--roll-back', ctx.next, 'bbbb'],
    });

    expect(result).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr: `the host names no previous system to roll back to (aaaa ${collected})\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it refuses a rollback without waiting while another switch holds the lock',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\nbbbb ${ctx.next}\n`);
    await writeFile(ctx.previous, `aaaa ${ctx.running}\n`);

    // flock holds the switch lock while the script runs, as a switch that still runs does
    const wrapper = join(ctx.tempDirectory, 'locked.sh');

    await writeFile(wrapper, 'lock="$1"\nshift\nexec flock "$lock" bash "$@"\n');

    const result = await runBashScript({
      ...ctx,
      script: wrapper,
      args: [ctx.env.LOCK_FILE, ctx.script, '--roll-back', ctx.next, 'bbbb'],
      commands: [...ctx.commands, 'flock'],
    });

    expect(result).toStrictEqual({
      exitCode: 75,
      stdout: '',
      stderr: `refused: another switch holds ${ctx.env.LOCK_FILE}\n`,
    });

    expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it records the switched commit and when its attempt started in the textfile folder',
  async () => {
    const ctx = await setupTest();

    await mkdir(ctx.textfile);
    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock', 'mktemp', 'chmod'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    const attempts = await readFile(ctx.attempts, 'utf8');

    const [, startedAtSeconds] = attempts.split(' ');

    expect({
      result,
      attempts,
      record: await readFile(join(ctx.textfile, 'host_switch_success.prom'), 'utf8'),
      files: await readdir(ctx.textfile),
    }).toStrictEqual({
      result: { exitCode: 0, stdout: '', stderr: '' },
      attempts: `invocation-2 ${startedAtSeconds} bbbb\n`,
      record: [
        '# HELP host_switch_last_success_timestamp_seconds When the last host switch activation that passed started.',
        '# TYPE host_switch_last_success_timestamp_seconds gauge',
        `host_switch_last_success_timestamp_seconds{commit="bbbb"} ${startedAtSeconds}`,
        '',
      ].join('\n'),
      files: ['host_switch_success.prom'],
    });
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined).each([
  ['in the same microsecond as', '1700000000.000000'],
  ['before', '1699999999.500000'],
])(
  'it starts an attempt a microsecond after the last one when the clock reads %s that start',
  async (_spoken, clock) => {
    const ctx = await setupTest();

    await mkdir(ctx.textfile);
    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);
    await writeFile(ctx.attempts, 'invocation-1 1700000000.000000 aaaa\n');

    // the clock of the attempt, as GNU date prints +%s.%6N
    createStubBin(ctx.stubDirectory, 'date', {
      answers: [{ args: ['+%s.%6N'], stdout: `${clock}\n` }],
    });

    const result = await runBashScript({
      ...ctx,
      commands: [
        ...ctx.commands.filter((command) => command !== 'date'),
        'flock',
        'mktemp',
        'chmod',
      ],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    expect({
      result,
      attempts: await readFile(ctx.attempts, 'utf8'),
      record: await readFile(join(ctx.textfile, 'host_switch_success.prom'), 'utf8'),
    }).toStrictEqual({
      result: { exitCode: 0, stdout: '', stderr: '' },
      attempts: 'invocation-1 1700000000.000000 aaaa\ninvocation-2 1700000000.000001 bbbb\n',
      record: expect.toEndWith(
        'host_switch_last_success_timestamp_seconds{commit="bbbb"} 1700000000.000001\n',
      ),
    });
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it appends its attempt after the last 19 that the host recorded',
  async () => {
    const ctx = await setupTest();

    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    await writeFile(
      ctx.attempts,
      Array.from({ length: 20 }, (_, index) => `old-${String(index)} 100 aaaa\n`).join(''),
    );

    await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    const text = await readFile(ctx.attempts, 'utf8');

    const attempts = text.trimEnd().split('\n');

    expect({ count: attempts.length, first: attempts[0], last: attempts.at(-1) }).toStrictEqual({
      count: 20,
      first: 'old-1 100 aaaa',
      last: expect.toStartWith('invocation-2 '),
    });
  },
);

test.skipIf(Bun.which('flock') === null && process.env['CI'] === undefined)(
  'it passes a switch whose success record cannot be written, and logs the failed write',
  async () => {
    const ctx = await setupTest();

    await mkdir(ctx.textfile);
    await writeFile(ctx.switches, `aaaa ${ctx.running}\n`);

    // a mktemp that fails as GNU coreutils' does on a folder it cannot write
    createStubBin(ctx.stubDirectory, 'mktemp', {
      answers: [
        {
          args: [],
          exitCode: 1,
          stderr:
            "mktemp: failed to create file via template '.host_switch_success.XXXXXX': Permission denied\n",
        },
      ],
    });

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'flock', 'chmod'],
      args: [ctx.next, 'bbbb', 'aaaa'],
    });

    expect({ result, files: await readdir(ctx.textfile) }).toStrictEqual({
      result: {
        exitCode: 0,
        stdout: '',
        stderr: [
          "mktemp: failed to create file via template '.host_switch_success.XXXXXX': Permission denied",
          `activate-system: recording the switch's success in ${ctx.textfile} failed`,
          '',
        ].join('\n'),
      },
      files: [],
    });
  },
);

test('it fails with a usage error when it gets one argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.next] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      "usage: activate-system.sh <system> <commit> [<expected commit> [<copy of impd's database>]] | --roll-back <failed system> <failed commit>\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it fails with a usage error when a rollback gets one argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['--roll-back', ctx.next] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      "usage: activate-system.sh <system> <commit> [<expected commit> [<copy of impd's database>]] | --roll-back <failed system> <failed commit>\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
