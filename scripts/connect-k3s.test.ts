import { expect, mock, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { connectK3s } from './connect-k3s.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer, StubCall, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { createStubKubeconfigOp } from './src/test-utils/create-stub-kubeconfig-op.ts';
import { readPipedArgv } from './src/test-utils/read-piped-argv.ts';
import { writeFileModesScript } from './src/test-utils/write-file-modes-script.ts';
import { toPipedStdinArgv } from './to-piped-stdin-argv.ts';
import { toShellArg } from './to-shell-arg.ts';

// the temp folder holds the vault and the .env, which the script writes
async function setupTest() {
  const temp = createTempDir('connect-k3s-');
  const vaultDirectory = join(temp.path, 'vault');
  const dotenv = join(temp.path, '.env');
  const constants = join(temp.path, 'constants.json');
  const program = join(temp.path, 'connect-k3s');
  const modeBound = join(temp.path, 'run.sh');

  await mkdir(join(vaultDirectory, 'cloud-deploy'), { recursive: true });
  await writeFile(constants, '{"k3s":{"apiPort":6443}}\n');

  // the real program, for a case that a file mode refuses, which must bind a run as root too
  await writeFile(
    program,
    `exec ${toShellArg(process.execPath)} ${toShellArg(join(import.meta.dir, 'connect-k3s.ts'))} "$@"\n`,
  );

  const modeBoundCommands = await writeFileModesScript(modeBound, program);

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const answered: ((call: StubCall) => StubAnswer | undefined)[] = [];
  const stubDirectory = join(temp.path, 'bin');

  // runs the stand-in file at the folder's path in place of the program, never one from the PATH
  const runStub = (name: string): StubHandler => {
    const path = join(stubDirectory, name);
    const answerStub = buildRealProgramHandler([path], { PATH: '/usr/bin:/bin' });

    // a call that pipes its stdin runs under the real bash, so the stand-in gets that pipe
    const answerPiped = buildRealProgramHandler(['bash'], { PATH: '/usr/bin:/bin' });

    return (call) => {
      const command = readPipedArgv(call.argv);
      const stubArgv = [path, ...command.argv.slice(1)];
      const argv = command.piped ? toPipedStdinArgv(stubArgv) : stubArgv;
      const answerCall = command.piped ? answerPiped : answerStub;

      return command.argv[0] === name ? answerCall({ ...call, argv }) : undefined;
    };
  };

  const runner = buildStubRunner(
    (call) => answered.map((handler) => handler(call)).find((found) => found !== undefined),
    runStub('op'),
    (call) => (call.argv[0] === 'curl' ? {} : undefined),
    buildRealProgramHandler(['grep'], { PATH: '/usr/bin:/bin' }),
  );

  const answer = (
    name: string,
    stub: Readonly<{
      answers: readonly Readonly<{
        args: readonly string[];
        stdout?: string;
        stderr?: string;
        exitCode?: number;
      }>[];
    }>,
  ) => {
    // an empty args list answers any call of the program
    answered.push((call) =>
      call.argv[0] === name
        ? stub.answers.find(
            (row) => row.args.length === 0 || Bun.deepEquals(row.args, call.argv.slice(1)),
          )
        : undefined,
    );
  };

  return {
    stubDirectory,
    vaultDirectory,
    dotenv,
    constants,
    document: join(vaultDirectory, 'cloud-deploy', 'k3s-kubeconfig', 'kubeconfig.yaml'),
    answer,
    calls: () =>
      runner.calls
        .map((call) => ({ name: call.argv[0], argv: call.argv.slice(1) }))
        .filter((call) => call.name !== 'grep'),
    checkCall: (host: string) => ({
      name: 'curl',
      argv: [
        '-sS',
        '-o',
        '/dev/null',
        '--max-time',
        '10',
        '--cacert',
        '/dev/stdin',
        `https://${host}:6443/livez`,
      ],
    }),
    pipedCall: (args: readonly string[]) => ({
      name: 'bash',
      argv: ['-p', '-c', 'exec "$@" < <(cat)', 'bash', 'op', ...args],
    }),
    connect: async (args: readonly string[]) => {
      const exitCode = await connectK3s({
        args,
        constantsPath: constants,
        dotenvPath: dotenv,
        run: runner.run,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },

    // runs from the temp folder, whose .env the program reads and writes
    runModeBound: () =>
      runBashScript({
        tempDirectory: temp.path,
        stubDirectory,
        script: modeBound,
        args: [],
        commands: ['bash', 'cat', 'grep', ...modeBoundCommands],
        env: {},
      }),
  };
}

test('it stores a new kubeconfig with the tailnet server and adds its reference to env', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout:
          'apiVersion: v1\nclusters:\n- cluster:\n    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n  name: default\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; before you apply, run: bun run ops:preview -- --refresh --run-program --diff\n',
    stderr: '',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'create',
      '--vault',
      'cloud-deploy',
      '--title',
      'k3s-kubeconfig',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  // the kubeconfig is in no argv, and op gets it on stdin
  expect(ctx.calls().flatMap((call) => call.argv)).toSatisfyAll(
    (arg: string) => !arg.includes('apiVersion'),
  );

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe(
    'apiVersion: v1\nclusters:\n- cluster:\n    server: https://100.69.47.33:6443\n    certificate-authority-data: Y2E=\n  name: default\n',
  );

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe(
    'ONIDEL_API_KEY=op://cloud/onidel/credential\n\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n',
  );
});

test('it replaces the stored kubeconfig and leaves an env that has its reference', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout:
          'apiVersion: v1\n    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await mkdir(join(ctx.vaultDirectory, 'cloud-deploy', 'k3s-kubeconfig'));
  await writeFile(ctx.document, 'old: kubeconfig\n');
  await writeFile(ctx.dotenv, 'K3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; before you apply, run: bun run ops:preview -- --refresh --run-program --diff\n',
    stderr: '',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'edit',
      'k3s-kubeconfig',
      '--vault',
      'cloud-deploy',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe(
    'apiVersion: v1\n    server: https://100.69.47.33:6443\n    certificate-authority-data: Y2E=\n',
  );

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('K3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n');
});

test('it reads the named host and points the server at it', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'K3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n');

  const result = await ctx.connect(['geoffcloud-2']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; before you apply, run: bun run ops:preview -- --refresh --run-program --diff\n',
    stderr: '',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud-2', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('geoffcloud-2'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'create',
      '--vault',
      'cloud-deploy',
      '--title',
      'k3s-kubeconfig',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe(
    '    server: https://geoffcloud-2:6443\n    certificate-authority-data: Y2E=\n',
  );
});

test('it writes env with its reference when none is there', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; before you apply, run: bun run ops:preview -- --refresh --run-program --diff\n',
    stderr: `grep: ${ctx.dotenv}: No such file or directory\n`,
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'create',
      '--vault',
      'cloud-deploy',
      '--title',
      'k3s-kubeconfig',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe(
    '\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n',
  );
});

test('it stores nothing when the api has no valid certificate for the address', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  // curl's exit code for a certificate it can't verify, from its man page
  ctx.answer('curl', { answers: [{ args: [], exitCode: 60 }] });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 60,
    stdout: '',
    stderr:
      'stored nothing: https://100.69.47.33:6443/livez did not answer with a certificate valid for it\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
  ]);
});

test('it fails with ssh exit 255 and stores nothing when the host does not answer', async () => {
  const ctx = await setupTest();

  // OpenSSH's sshconnect.c line for a host that does not answer, ended with CR LF
  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr: 'ssh: connect to host 100.69.47.33 port 22: Connection timed out\r\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 100.69.47.33 port 22: Connection timed out\r\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
  ]);

  expect(readdirSync(join(ctx.vaultDirectory, 'cloud-deploy'))).toStrictEqual([]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test('it fails with exit 1 and stores nothing when the host has no k3s kubeconfig', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr: 'cat: /etc/rancher/k3s/k3s.yaml: No such file or directory\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'cat: /etc/rancher/k3s/k3s.yaml: No such file or directory\n',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
  ]);

  expect(readdirSync(join(ctx.vaultDirectory, 'cloud-deploy'))).toStrictEqual([]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test('it fails with op exit 1 and leaves env when the new document is refused', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, { ...ctx, failAt: 'document-create' });

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests.\n",
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'create',
      '--vault',
      'cloud-deploy',
      '--title',
      'k3s-kubeconfig',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  expect(readdirSync(join(ctx.vaultDirectory, 'cloud-deploy'))).toStrictEqual([]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test('it fails with op exit 1 and keeps the stored kubeconfig when the edit is refused', async () => {
  const ctx = await setupTest();

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, { ...ctx, failAt: 'document-edit' });

  await mkdir(join(ctx.vaultDirectory, 'cloud-deploy', 'k3s-kubeconfig'));
  await writeFile(ctx.document, 'old: kubeconfig\n');
  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests.\n",
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'edit',
      'k3s-kubeconfig',
      '--vault',
      'cloud-deploy',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe('old: kubeconfig\n');

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test.skipIf(
  process.getuid?.() === 0 && Bun.which('setpriv') === null && process.env['CI'] === undefined,
)('it fails with exit 1 after storing when it may not append to env', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubBin(ctx.stubDirectory, 'curl', { answers: [{ args: [] }] });
  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');
  await chmod(ctx.dotenv, 0o444);

  const result = await ctx.runModeBound();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'connect-k3s: .env: Permission denied\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    {
      name: 'op',
      argv: [
        'document',
        'create',
        '--vault',
        'cloud-deploy',
        '--title',
        'k3s-kubeconfig',
        '--file-name',
        'kubeconfig.yaml',
        '-',
      ],
    },
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe(
    '    server: https://100.69.47.33:6443\n    certificate-authority-data: Y2E=\n',
  );

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test.skipIf(
  process.getuid?.() === 0 && Bun.which('setpriv') === null && process.env['CI'] === undefined,
)('it completes env on a second run after a failed env write', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  createStubBin(ctx.stubDirectory, 'curl', { answers: [{ args: [] }] });
  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');
  await chmod(ctx.dotenv, 0o444);

  await ctx.runModeBound();

  await chmod(ctx.dotenv, 0o644);

  ctx.answer('ssh', {
    answers: [
      {
        args: [],
        stdout: '    server: https://127.0.0.1:6443\n    certificate-authority-data: Y2E=\n',
      },
    ],
  });

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; before you apply, run: bun run ops:preview -- --refresh --run-program --diff\n',
    stderr: '',
  });

  expect(ctx.calls()).toStrictEqual([
    { name: 'ssh', argv: ['root@100.69.47.33', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    ctx.checkCall('100.69.47.33'),
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    ctx.pipedCall([
      'document',
      'edit',
      'k3s-kubeconfig',
      '--vault',
      'cloud-deploy',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe(
    '    server: https://100.69.47.33:6443\n    certificate-authority-data: Y2E=\n',
  );

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe(
    'ONIDEL_API_KEY=op://cloud/onidel/credential\n\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n',
  );
});

test('it fails with exit 1 and calls nothing when the constants hold no api port', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.constants, '{"k3s":{}}\n');

  const result = await ctx.connect([]);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '' });
  expect(ctx.calls()).toStrictEqual([]);
});
