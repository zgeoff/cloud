import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { ops } from './ops.ts';
import { runProcess } from './run-process.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { createStubBashSsh } from './src/test-utils/create-stub-bash-ssh.ts';

function setupTest() {
  const temp = createTempDir('ops-');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const repo = '/srv/cloud';

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    hostDirectory: join(temp.path, 'host'),
    hostStubDirectory: join(temp.path, 'host-bin'),
    repo,
    infra: join(repo, 'infra'),
    printOut,
    printErr,

    // runs the verb with every command it starts answered by the handlers, and returns the calls
    run: async (args: readonly string[], ...handlers: readonly StubHandler[]) => {
      const runner = buildStubRunner(...handlers);

      const exitCode = await ops({
        args,
        repo,
        host: '',
        run: runner.run,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        exitCode,
        calls: runner.calls.map((call) => ({ argv: call.argv, options: call.options })),
      };
    },

    // the real program, whose PATH holds the stand-ins alone, in a folder with no .env
    spawnOps: (
      args: readonly string[],
      options: Readonly<{ stdin?: string; env?: Readonly<Record<string, string>> }>,
    ) =>
      runProcess([process.execPath, join(import.meta.dir, 'ops.ts'), ...args], {
        cwd: temp.path,
        env: { PATH: join(temp.path, 'bin'), ...options.env },
        ...(options.stdin === undefined ? {} : { stdin: Buffer.from(options.stdin) }),
      }),

    // the call that lists the runs of a push of one workflow in one status
    listRuns: (workflow: string, status: string) => [
      'gh',
      'run',
      'list',
      '-R',
      'zgeoff/cloud',
      '--workflow',
      workflow,
      '--event',
      'push',
      '--status',
      status,
      '-L',
      '100',
      '--json',
      'status,url',
    ],
  };
}

test('it switch host runs switch geoffcloud with its flag and passes its failure through', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['switch-host', '--stop-ordinary-page-imps'], () => ({
    exitCode: 1,
    stderr: 'the build printed no system path\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'the build printed no system path\n',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: [
        'env',
        'SWITCH_TARGET=geoffcloud',
        'bash',
        '/srv/cloud/scripts/switch-geoffcloud.sh',
        '--stop-ordinary-page-imps',
      ],
      options: { cwd: ctx.repo },
    },
  ]);
});

test('it switch home runs the same script for the home server, with its flag', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['switch-home', '--build-only'], () => ({}));

  expect(result).toStrictEqual({
    exitCode: 0,
    calls: [
      {
        argv: [
          'env',
          'SWITCH_TARGET=geoffcloud-home',
          'bash',
          '/srv/cloud/scripts/switch-geoffcloud.sh',
          '--build-only',
        ],
        options: { cwd: ctx.repo },
      },
    ],
  });
});

test('it main run dispatches on main by default', async () => {
  const ctx = setupTest();

  // gh workflow run prints the new run's URL on stdout; gh help workflow run
  const result = await ctx.run(['main-run'], () => ({
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/44\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/44\n',
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: ['gh', 'workflow', 'run', 'main.yml', '-R', 'zgeoff/cloud', '--ref', 'main'],
      options: { cwd: ctx.repo },
    },
  ]);
});

test('it main run dispatches on the branch it is given', async () => {
  const ctx = setupTest();

  // gh workflow run prints the new run's URL on stdout; gh help workflow run
  const result = await ctx.run(['main-run', 'rename-backup-unit'], () => ({
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/45\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/45\n',
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: [
        'gh',
        'workflow',
        'run',
        'main.yml',
        '-R',
        'zgeoff/cloud',
        '--ref',
        'rename-backup-unit',
      ],
      options: { cwd: ctx.repo },
    },
  ]);
});

test('it main run names the slow tests with tests', async () => {
  const ctx = setupTest();

  // gh workflow run prints the new run's URL on stdout; gh help workflow run
  const result = await ctx.run(['main-run', '--tests', 'test-agent-image provider'], () => ({
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/46\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'https://github.com/zgeoff/cloud/actions/runs/46\n',
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: [
        'gh',
        'workflow',
        'run',
        'main.yml',
        '-R',
        'zgeoff/cloud',
        '--ref',
        'main',
        '-f',
        'tests=test-agent-image provider',
      ],
      options: { cwd: ctx.repo },
    },
  ]);
});

test('it main run exits 2 without a call for an empty tests list', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['main-run', '--tests', '']);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "usage: ops.ts main-run [--tests '<job names>'] [<branch>]\n",
  });

  expect(result.calls).toStrictEqual([]);
});

test.each([
  { given: 'two branches', args: ['main-run', 'one', 'two'] },
  { given: 'an empty branch', args: ['main-run', ''] },
])('it main run exits 2 without a call for $given', async (row) => {
  const ctx = setupTest();

  const result = await ctx.run(row.args);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "usage: ops.ts main-run [--tests '<job names>'] [<branch>]\n",
  });

  expect(result.calls).toStrictEqual([]);
});

test('it preview runs the preview script from the repo root with its flags', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['preview', '--refresh'], () => ({
    stdout: 'Resources:\n    42 unchanged\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: 'Resources:\n    42 unchanged\n', stderr: '' });

  expect(result.calls).toStrictEqual([
    { argv: ['bun', 'run', 'preview', '--', '--refresh'], options: { cwd: ctx.repo } },
  ]);
});

test('it up refuses naming each deploy prod run that is in progress or waiting', async () => {
  const ctx = setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  const result = await ctx.run(['up', '--yes'], (call) => {
    const listed: Readonly<Record<string, string>> = {
      in_progress:
        '[{"status":"in_progress","url":"https://github.com/zgeoff/cloud/actions/runs/42"}]\n',
      waiting: '[{"status":"waiting","url":"https://github.com/zgeoff/cloud/actions/runs/46"}]\n',
    };

    return { stdout: (call.argv[6] === 'main.yml' && listed[call.argv[10] ?? '']) || '[]\n' };
  });

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'ops: a Main or Host run of a push has not completed; wait for it, then run the verb again:\n  waiting https://github.com/zgeoff/cloud/actions/runs/46\n  in_progress https://github.com/zgeoff/cloud/actions/runs/42\n',
  });

  expect(result.calls).toStrictEqual(
    ['main.yml', 'host.yml'].flatMap((workflow) =>
      ['requested', 'pending', 'waiting', 'queued', 'in_progress'].map((status) => ({
        argv: ctx.listRuns(workflow, status),
        options: {},
      })),
    ),
  );
});

test.each([{ verb: 'up' }, { verb: 'cancel-prod-lock' }])(
  'it $verb refuses for a run that starts between two queries',
  async (row) => {
    const ctx = setupTest();

    // the run is queued when gh is first asked, and in progress from then on; gh help run list
    const states = ['queued'];

    const result = await ctx.run([row.verb, '--yes'], (call) => {
      const state = states.shift() ?? 'in_progress';

      return {
        stdout:
          call.argv[6] === 'main.yml' && call.argv[10] === state
            ? `[{"status":"${state}","url":"https://github.com/zgeoff/cloud/actions/runs/47"}]\n`
            : '[]\n',
      };
    });

    expect({
      exitCode: result.exitCode,
      stdout: ctx.printOut.mock.calls.flat().join(''),
      stderr: ctx.printErr.mock.calls.flat().join(''),
    }).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'ops: a Main or Host run of a push has not completed; wait for it, then run the verb again:\n  in_progress https://github.com/zgeoff/cloud/actions/runs/47\n',
    });

    expect(result.calls).toStrictEqual(
      ['main.yml', 'host.yml'].flatMap((workflow) =>
        ['requested', 'pending', 'waiting', 'queued', 'in_progress'].map((status) => ({
          argv: ctx.listRuns(workflow, status),
          options: {},
        })),
      ),
    );
  },
);

test('it up runs the up script from the repo root when no deploy prod run is unfinished', async () => {
  const ctx = setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  const result = await ctx.run(['up', '--yes'], (call) => ({
    stdout: call.argv[0] === 'gh' ? '[]\n' : 'Update succeeded\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: 'Update succeeded\n', stderr: '' });

  expect(result.calls).toStrictEqual([
    ...['main.yml', 'host.yml'].flatMap((workflow) =>
      ['requested', 'pending', 'waiting', 'queued', 'in_progress'].map((status) => ({
        argv: ctx.listRuns(workflow, status),
        options: {},
      })),
    ),
    { argv: ['bun', 'run', 'up', '--', '--yes'], options: { cwd: ctx.repo } },
  ]);
});

test('it up stops with gh s error and exit when gh cannot list the runs', async () => {
  const ctx = setupTest();

  // gh exits 4 with this message when it holds no token; gh help exit-codes, gh help environment
  const result = await ctx.run(['up', '--yes'], () => ({
    exitCode: 4,
    stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 4,
    stdout: '',
    stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
  });

  expect(result.calls).toStrictEqual([
    { argv: ctx.listRuns('main.yml', 'requested'), options: {} },
  ]);
});

test('it up runs nothing when gh answers with no list of runs', async () => {
  const ctx = setupTest();
  const running = ctx.run(['up'], () => ({ stdout: '{"message":"Bad credentials"}\n' }));

  await expect(running).rejects.toThrow('ops: gh listed no array of runs');
});

test('it switch agent image runs the switch script with the image', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['switch-agent-image', 'agent-7c1e2d4'], () => ({
    stdout: 'the cloud target already runs agent-7c1e2d4\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'the cloud target already runs agent-7c1e2d4\n',
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: ['bun', '/srv/cloud/scripts/switch-agent-image.ts', 'agent-7c1e2d4'],
      options: { cwd: ctx.repo },
    },
  ]);
});

test('it host runs the command on geoffcloud with the caller s stdin', async () => {
  const ctx = setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  const result = await ctx.spawnOps(
    ['host', 'bash -c "install -m 600 /dev/stdin drop && cat drop"'],
    { stdin: 'a value sent on stdin\n' },
  );

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({ exitCode: 0, stdout: 'a value sent on stdin\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@100.69.47.33',
      'bash -c "install -m 600 /dev/stdin drop && cat drop"',
    ],
  ]);
});

test('it host runs the command on the host GEOFFCLOUD HOST names and passes its exit through', async () => {
  const ctx = setupTest();

  createStubBashSsh(ctx.stubDirectory, {
    host: 'root@cloud-staging',
    hostDirectory: ctx.hostDirectory,
    hostStubDirectory: ctx.hostStubDirectory,
  });

  const result = await ctx.spawnOps(['host', 'bash -c "echo inactive; exit 3"'], {
    env: { GEOFFCLOUD_HOST: 'root@cloud-staging' },
  });

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({ exitCode: 3, stdout: 'inactive\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@cloud-staging', 'bash -c "echo inactive; exit 3"'],
  ]);
});

// a terminal's Ctrl-C reaches the whole group, and a signal from a supervisor this process alone
test.each([
  { signal: 'SIGINT' as const, group: true, trap: 'INT' },
  { signal: 'SIGTERM' as const, group: false, trap: 'TERM' },
])('it waits for its command to answer $signal and passes its exit through', async (row) => {
  const ctx = setupTest();

  await mkdir(ctx.stubDirectory, { recursive: true });

  // a plain script, because createStubBin's stand-in passes on a signal that the group already sent
  await writeFile(
    join(ctx.stubDirectory, 'ssh'),
    [
      '#!/bin/bash',
      '/bin/sleep 30 > /dev/null 2>&1 &',
      `trap 'kill "$!" 2>/dev/null; echo stopped; exit 7' ${row.trap}`,
      'echo ready',
      'wait',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const subprocess = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'ops.ts'), 'host', 'bash -c true'],
    {
      cwd: ctx.tempDirectory,
      env: { PATH: ctx.stubDirectory },
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    },
  );

  const reader = subprocess.stdout.getReader();

  const ready = await reader.read();

  const target = row.group ? -subprocess.pid : subprocess.pid;

  process.kill(target, row.signal);

  const stopped = await reader.read();

  const stderr = await new Response(subprocess.stderr).text();

  const exitCode = await subprocess.exited;

  expect({
    exitCode,
    stdout: `${Buffer.from(ready.value ?? []).toString()}${Buffer.from(stopped.value ?? []).toString()}`,
    stderr,
  }).toStrictEqual({ exitCode: 7, stdout: 'ready\nstopped\n', stderr: '' });
});

test('it host exits 2 without a call when the command is missing', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['host']);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "usage: ops.ts host '<remote command>'\n",
  });

  expect(result.calls).toStrictEqual([]);
});

test('it cancel prod lock runs pulumi cancel on prod from infra when no deploy prod run is unfinished', async () => {
  const ctx = setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  const result = await ctx.run(['cancel-prod-lock', '--yes'], (call) => ({
    stdout:
      call.argv[0] === 'gh'
        ? '[]\n'
        : "The currently running update for 'prod' has been canceled!\n",
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: "The currently running update for 'prod' has been canceled!\n",
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
    ...['main.yml', 'host.yml'].flatMap((workflow) =>
      ['requested', 'pending', 'waiting', 'queued', 'in_progress'].map((status) => ({
        argv: ctx.listRuns(workflow, status),
        options: {},
      })),
    ),
    {
      argv: [
        'op',
        'run',
        '--env-file=../.env',
        '--',
        'pulumi',
        'cancel',
        '--stack',
        'prod',
        '--yes',
      ],
      options: { cwd: ctx.infra },
    },
  ]);
});

test('it cancel prod lock refuses while a host run is queued', async () => {
  const ctx = setupTest();

  // gh run list --status --json prints an array of the named fields of the runs in that status,
  // an empty one when none is; gh help run list
  const result = await ctx.run(['cancel-prod-lock', '--yes'], (call) => ({
    stdout:
      call.argv[6] === 'host.yml' && call.argv[10] === 'queued'
        ? '[{"status":"queued","url":"https://github.com/zgeoff/cloud/actions/runs/43"}]\n'
        : '[]\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'ops: a Main or Host run of a push has not completed; wait for it, then run the verb again:\n  queued https://github.com/zgeoff/cloud/actions/runs/43\n',
  });

  expect(result.calls).toStrictEqual(
    ['main.yml', 'host.yml'].flatMap((workflow) =>
      ['requested', 'pending', 'waiting', 'queued', 'in_progress'].map((status) => ({
        argv: ctx.listRuns(workflow, status),
        options: {},
      })),
    ),
  );
});

test('it dry run prints the check and the command and runs neither', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['cancel-prod-lock', '--dry-run', '--yes']);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: `check: no Main or Host run of a push of zgeoff/cloud is queued or in progress\nrun in ${ctx.infra}: op run --env-file=../.env -- pulumi cancel --stack prod --yes\n`,
    stderr: '',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it dry run quotes each word as bash printf does', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['host', '--dry-run', 'systemctl status "k3s" && echo $HOME']);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: `${String.raw`run in /srv/cloud: ssh -o BatchMode=yes root@100.69.47.33 systemctl\ status\ \"k3s\"\ \&\&\ echo\ \$HOME`}\n`,
    stderr: '',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it exits 2 with the verbs for an unknown verb', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['destroy']);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: ops.ts <verb> [--dry-run] [<argument>…], where <verb> is one of: switch-host switch-home main-run preview up switch-agent-image host cancel-prod-lock store-nixie-verify-kubeconfig\n',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it store nixie verify kubeconfig runs the store script and passes its failure through', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['store-nixie-verify-kubeconfig'], () => ({
    exitCode: 1,
    stderr: 'write-nixie-verify-kubeconfig: kubectl minted no token for nixie-verify (exit 1)\n',
  }));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'write-nixie-verify-kubeconfig: kubectl minted no token for nixie-verify (exit 1)\n',
  });

  expect(result.calls).toStrictEqual([
    {
      argv: ['bun', '/srv/cloud/scripts/write-nixie-verify-kubeconfig.ts'],
      options: { cwd: ctx.repo },
    },
  ]);
});

test('it store nixie verify kubeconfig exits 2 without a call for an argument', async () => {
  const ctx = setupTest();

  const result = await ctx.run(['store-nixie-verify-kubeconfig', '90d']);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: ops.ts store-nixie-verify-kubeconfig\n',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it has a package script for each verb and none other', async () => {
  const manifest = await import('../package.json');

  expect(
    Object.entries(manifest.scripts).filter(([name]) => name.startsWith('ops:')),
  ).toStrictEqual(
    [
      'switch-host',
      'switch-home',
      'main-run',
      'preview',
      'up',
      'switch-agent-image',
      'host',
      'cancel-prod-lock',
      'store-nixie-verify-kubeconfig',
    ].map((verb) => [`ops:${verb}`, `bun scripts/ops.ts ${verb}`]),
  );
});
