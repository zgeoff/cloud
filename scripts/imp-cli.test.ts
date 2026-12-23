import { expect, test } from 'bun:test';
import {
  buildHostImpArgv,
  buildImpArgv,
  formatImpCommand,
  loadHostImpCommand,
  loadHostImpJSON,
  loadImpJSON,
} from './imp-cli.ts';
import { buildMockCredentialsHostScenario } from './src/test-utils/build-mock-credentials-host-scenario.ts';
import { buildStubCredentialsHost } from './src/test-utils/build-stub-credentials-host.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

test('#buildImpArgv puts imp’s CLI before the arguments', () => {
  expect(buildImpArgv(['image', 'rm', 'agent-abc1234'])).toStrictEqual([
    'impz',
    'image',
    'rm',
    'agent-abc1234',
  ]);
});

test('#buildHostImpArgv runs the CLI in imp-host without -i when the call reads no stdin', () => {
  expect(buildHostImpArgv(['token', 'ls'])).toStrictEqual([
    'podman',
    'exec',
    'imp-host',
    'impz',
    'token',
    'ls',
  ]);
});

test('#buildHostImpArgv passes podman -i when the call reads stdin', () => {
  expect(buildHostImpArgv(['secret', 'add', 'glm'], { stdin: true })).toStrictEqual([
    'podman',
    'exec',
    '-i',
    'imp-host',
    'impz',
    'secret',
    'add',
    'glm',
  ]);
});

test('#buildHostImpArgv passes each env name to podman without a value, so podman copies its own', () => {
  expect(
    buildHostImpArgv(['token', 'whoami', '--json'], { env: ['IMP_TOKEN', 'IMP_URL'] }),
  ).toStrictEqual([
    'podman',
    'exec',
    '-e',
    'IMP_TOKEN',
    '-e',
    'IMP_URL',
    'imp-host',
    'impz',
    'token',
    'whoami',
    '--json',
  ]);
});

test('#formatImpCommand writes the call as a person types it', () => {
  expect(formatImpCommand(['token', 'rm', 'atc-cloud'])).toBe('impz token rm atc-cloud');
});

test('#loadImpJSON parses the answer of the call it runs with --json', async () => {
  const stub = buildStubRunner(() => ({ stdout: '[{"name":"agent-check-abc1234"}]\n' }));

  const list = await loadImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {} }, ['ls']);

  expect(list).toStrictEqual([{ name: 'agent-check-abc1234' }]);
  expect(stub.calls.map((call) => call.argv)).toStrictEqual([['impz', 'ls', '--json']]);
});

test('#loadImpJSON stops when imp prints no JSON, naming the call without --json', async () => {
  const stub = buildStubRunner(() => ({ stdout: 'NAME  IMAGE\n' }));

  await expect(
    loadImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {} }, ['image', 'ls']),
  ).rejects.toMatchObject({ exitCode: 1, message: 'no JSON from impz image ls' });
});

test('#loadImpJSON stops with imp’s exit code when the call fails', async () => {
  const stub = buildStubRunner(() => ({ exitCode: 4, stderr: 'imp: UNAUTHORIZED\n' }));

  await expect(
    loadImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {} }, ['ls']),
  ).rejects.toMatchObject({ exitCode: 4 });
});

test.each([
  ['an impz that lacks create', false, "'token' 'ls' '--json'"],
  ['an impz that has create', true, "'tokens' 'list'"],
])(
  '#loadHostImpJSON reads impd’s tokens over ssh as root from %s',
  async (_label, hasRenamedImpz, words) => {
    const host = buildMockCredentialsHostScenario({ hasRenamedImpz });
    const stub = buildStubRunner(buildStubCredentialsHost(host).answer);

    const tokens = await loadHostImpJSON(
      { run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' },
      ['token', 'ls'],
    );

    expect(tokens).toStrictEqual(host.tokens);

    expect(stub.calls).toStrictEqual([
      {
        argv: [
          'ssh',
          '-o',
          'BatchMode=yes',
          '-o',
          'ConnectTimeout=15',
          'root@geoffcloud',
          "'podman' 'exec' 'imp-host' 'impz' 'create' '--help'",
        ],
        stdin: '',
        options: { timeoutMs: 120_000 },
      },
      {
        argv: [
          'ssh',
          '-o',
          'BatchMode=yes',
          '-o',
          'ConnectTimeout=15',
          'root@geoffcloud',
          `'podman' 'exec' 'imp-host' 'impz' ${words}`,
        ],
        stdin: '',
        options: { timeoutMs: 120_000 },
      },
    ]);
  },
);

test('#loadHostImpJSON stops with podman’s exit code when imp-host is stopped', async () => {
  const stub = buildStubRunner(
    buildStubCredentialsHost(buildMockCredentialsHostScenario({ stoppedAt: 'secret-ls' })).answer,
  );

  await expect(
    loadHostImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' }, [
      'secret',
      'ls',
    ]),
  ).rejects.toMatchObject({ exitCode: 125 });
});

test('#loadHostImpJSON stops when imp prints something other than JSON, naming the call without --json', async () => {
  const stub = buildStubRunner((call) =>
    call.argv.at(-1)?.endsWith("'create' '--help'") === true
      ? { exitCode: 2, stderr: 'impz: unknown command create\n' }
      : { stdout: 'imp: unknown command\n' },
  );

  await expect(
    loadHostImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' }, [
      'secret',
      'ls',
    ]),
  ).rejects.toMatchObject({ exitCode: 1, message: 'no JSON from impz secret ls' });
});

test.each([
  ['an impz that lacks create', false, 'secret', " '--json'"],
  ['an impz that has create', true, 'secrets', ''],
])(
  '#loadHostImpJSON sends its stdin through podman exec -i to %s, and none to the help call',
  async (_label, hasRenamedImpz, group, flag) => {
    const host = buildStubCredentialsHost(
      buildMockCredentialsHostScenario({ secrets: [], hasRenamedImpz }),
    );

    const stub = buildStubRunner(host.answer);

    await loadHostImpJSON(
      { run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' },
      [
        'secret',
        'add',
        'glm',
        '--kind',
        'custom',
        '--hosts',
        'api.z.ai',
        '--header',
        'authorization',
        '--scheme',
        'bearer',
      ],
      Buffer.from('zai_fixture_key\n'),
    );

    expect(host.secretValues).toStrictEqual({ glm: 'zai_fixture_key' });

    expect(stub.calls).toStrictEqual([
      {
        argv: [
          'ssh',
          '-o',
          'BatchMode=yes',
          '-o',
          'ConnectTimeout=15',
          'root@geoffcloud',
          "'podman' 'exec' 'imp-host' 'impz' 'create' '--help'",
        ],
        stdin: '',
        options: { timeoutMs: 120_000 },
      },
      {
        argv: [
          'ssh',
          '-o',
          'BatchMode=yes',
          '-o',
          'ConnectTimeout=15',
          'root@geoffcloud',
          `'podman' 'exec' '-i' 'imp-host' 'impz' '${group}' 'add' 'glm' '--kind' 'custom' '--hosts' 'api.z.ai' '--header' 'authorization' '--scheme' 'bearer'${flag}`,
        ],
        stdin: 'zai_fixture_key\n',
        options: { timeoutMs: 120_000 },
      },
    ]);
  },
);

test('#loadHostImpJSON names the renamed call when an impz that has create prints no JSON', async () => {
  const stub = buildStubRunner(() => ({ stdout: 'NAME  KIND\n' }));

  await expect(
    loadHostImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' }, [
      'secret',
      'ls',
    ]),
  ).rejects.toMatchObject({ exitCode: 1, message: 'no JSON from impz secrets list' });
});

test('#loadHostImpJSON asks for the help once for all the calls of one run', async () => {
  const stub = buildStubRunner(
    buildStubCredentialsHost(buildMockCredentialsHostScenario({ hasRenamedImpz: true })).answer,
  );

  const io = { run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' };

  await loadHostImpJSON(io, ['secret', 'ls']);
  await loadHostImpJSON(io, ['token', 'ls']);

  expect(stub.calls.map((call) => call.argv.at(-1))).toStrictEqual([
    "'podman' 'exec' 'imp-host' 'impz' 'create' '--help'",
    "'podman' 'exec' 'imp-host' 'impz' 'secrets' 'list'",
    "'podman' 'exec' 'imp-host' 'impz' 'tokens' 'list'",
  ]);
});

test.each([
  ['ssh', 255],
  ['podman', 125],
])(
  '#loadHostImpJSON asks for the help again after %s failed with %d',
  async (_program, exitCode) => {
    const host = buildStubCredentialsHost(
      buildMockCredentialsHostScenario({ hasRenamedImpz: true }),
    );

    const failures = [{ exitCode }, { exitCode }];
    const stub = buildStubRunner(() => failures.shift(), host.answer);
    const io = { run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' };

    await expect(loadHostImpJSON(io, ['secret', 'ls'])).rejects.toMatchObject({ exitCode });

    await loadHostImpJSON(io, ['secret', 'ls']);

    expect(stub.calls.map((call) => call.argv.at(-1))).toStrictEqual([
      "'podman' 'exec' 'imp-host' 'impz' 'create' '--help'",
      "'podman' 'exec' 'imp-host' 'impz' 'secret' 'ls' '--json'",
      "'podman' 'exec' 'imp-host' 'impz' 'create' '--help'",
      "'podman' 'exec' 'imp-host' 'impz' 'secrets' 'list'",
    ]);
  },
);

test.each([
  ['an impz that lacks create', false, 'impz token rm atc-cloud'],
  ['an impz that has create', true, 'impz tokens remove atc-cloud'],
])(
  '#loadHostImpCommand writes the call that a person types on %s',
  async (_label, hasRenamedImpz, command) => {
    const stub = buildStubRunner(
      buildStubCredentialsHost(buildMockCredentialsHostScenario({ hasRenamedImpz })).answer,
    );

    const text = await loadHostImpCommand(
      { run: stub.run, printOut: () => {}, printErr: () => {}, host: 'geoffcloud' },
      ['token', 'rm', 'atc-cloud'],
    );

    expect(text).toBe(command);
  },
);
