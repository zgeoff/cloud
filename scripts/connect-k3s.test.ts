import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubKubeconfigOp } from './src/test-utils/create-stub-kubeconfig-op.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';
import { writeFileModesScript } from './src/test-utils/write-file-modes-script.ts';

// runs connect-k3s.sh from a copy beside the shared constants it reads, with the temp folder, whose
// .env it writes, as its working directory
async function setupTest() {
  const temp = createTempDir('connect-k3s-');
  const vaultDirectory = join(temp.path, 'vault');
  const modeBound = join(temp.path, 'run.sh');

  await mkdir(join(temp.path, 'scripts'));
  await mkdir(join(temp.path, 'packages', 'topology'), { recursive: true });
  await mkdir(join(vaultDirectory, 'cloud-deploy'), { recursive: true });

  await copyFile(
    join(import.meta.dir, 'connect-k3s.sh'),
    join(temp.path, 'scripts', 'connect-k3s.sh'),
  );

  await copyFile(
    join(import.meta.dir, '../packages/topology/constants.json'),
    join(temp.path, 'packages', 'topology', 'constants.json'),
  );

  // for a case that a file mode refuses, which must bind a run as root too
  const modeBoundCommands = await writeFileModesScript(modeBound, 'scripts/connect-k3s.sh');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),

    // relative, as bash's error text carries it
    script: 'scripts/connect-k3s.sh',
    modeBound,
    modeBoundCommands,
    vaultDirectory,
    dotenv: join(temp.path, '.env'),
    document: join(vaultDirectory, 'cloud-deploy', 'k3s-kubeconfig', 'kubeconfig.yaml'),
    commands: ['jq', 'dirname', 'sed', 'grep'],
    env: {},
  };
}

test('it stores a new kubeconfig with the tailnet server and adds its reference to env', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          'apiVersion: v1\nclusters:\n- cluster:\n    server: https://127.0.0.1:6443\n  name: default\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; run: bun run up -- --yes\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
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
    'apiVersion: v1\nclusters:\n- cluster:\n    server: https://geoffcloud:6443\n  name: default\n',
  );

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe(
    'ONIDEL_API_KEY=op://cloud/onidel/credential\n\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n',
  );
});

test('it replaces the stored kubeconfig and leaves an env that has its reference', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: 'apiVersion: v1\n    server: https://127.0.0.1:6443\n' }],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await mkdir(join(ctx.vaultDirectory, 'cloud-deploy', 'k3s-kubeconfig'));
  await writeFile(ctx.document, 'old: kubeconfig\n');
  await writeFile(ctx.dotenv, 'K3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n');

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; run: bun run up -- --yes\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    {
      name: 'op',
      argv: [
        'document',
        'edit',
        'k3s-kubeconfig',
        '--vault',
        'cloud-deploy',
        '--file-name',
        'kubeconfig.yaml',
        '-',
      ],
    },
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe('apiVersion: v1\n    server: https://geoffcloud:6443\n');

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('K3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n');
});

test('it reads the named host and points the server at it', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '    server: https://127.0.0.1:6443\n' }],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'K3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n');

  const result = await runBashScript({ ...ctx, args: ['geoffcloud-2'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; run: bun run up -- --yes\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud-2', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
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

  expect(document).toBe('    server: https://geoffcloud-2:6443\n');
});

test('it writes env with its reference when none is there', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '    server: https://127.0.0.1:6443\n' }],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; run: bun run up -- --yes\n',
    stderr: 'grep: .env: No such file or directory\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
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

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe(
    '\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n',
  );
});

test('it fails with ssh exit 255 and stores nothing when the host does not answer', async () => {
  const ctx = await setupTest();

  // OpenSSH's sshconnect.c line for a host that does not answer, ended with CR LF
  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr: 'ssh: connect to host geoffcloud port 22: Connection timed out\r\n',
      },
    ],
  });

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host geoffcloud port 22: Connection timed out\r\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([{ name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] }]);

  expect(readdirSync(join(ctx.vaultDirectory, 'cloud-deploy'))).toStrictEqual([]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test('it fails with exit 1 and stores nothing when the host has no k3s kubeconfig', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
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

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'cat: /etc/rancher/k3s/k3s.yaml: No such file or directory\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([{ name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] }]);

  expect(readdirSync(join(ctx.vaultDirectory, 'cloud-deploy'))).toStrictEqual([]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test('it fails with op exit 1 and leaves env when the new document is refused', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '    server: https://127.0.0.1:6443\n' }],
  });

  createStubKubeconfigOp(ctx.stubDirectory, { ...ctx, failAt: 'document-create' });

  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests.\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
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

  expect(readdirSync(join(ctx.vaultDirectory, 'cloud-deploy'))).toStrictEqual([]);

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test('it fails with op exit 1 and keeps the stored kubeconfig when the edit is refused', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '    server: https://127.0.0.1:6443\n' }],
  });

  createStubKubeconfigOp(ctx.stubDirectory, { ...ctx, failAt: 'document-edit' });

  await mkdir(join(ctx.vaultDirectory, 'cloud-deploy', 'k3s-kubeconfig'));
  await writeFile(ctx.document, 'old: kubeconfig\n');
  await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests.\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
  ).toStrictEqual([
    { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
    { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
    {
      name: 'op',
      argv: [
        'document',
        'edit',
        'k3s-kubeconfig',
        '--vault',
        'cloud-deploy',
        '--file-name',
        'kubeconfig.yaml',
        '-',
      ],
    },
  ]);

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe('old: kubeconfig\n');

  const dotenv = await Bun.file(ctx.dotenv).text();

  expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
});

test.skipIf(process.getuid?.() === 0 && !Bun.which('setpriv') && !process.env['CI'])(
  'it fails with exit 1 after storing when it may not append to env',
  async () => {
    const ctx = await setupTest();

    createStubBin(ctx.stubDirectory, 'ssh', {
      answers: [{ args: [], stdout: '    server: https://127.0.0.1:6443\n' }],
    });

    createStubKubeconfigOp(ctx.stubDirectory, ctx);

    await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');
    await chmod(ctx.dotenv, 0o444);

    const result = await runBashScript({
      ...ctx,
      args: [],
      script: ctx.modeBound,
      commands: [...ctx.commands, ...ctx.modeBoundCommands],
    });

    expect(result).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'scripts/connect-k3s.sh: line 23: .env: Permission denied\n',
    });

    expect(
      readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, argv: call.argv })),
    ).toStrictEqual([
      { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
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

    expect(document).toBe('    server: https://geoffcloud:6443\n');

    const dotenv = await Bun.file(ctx.dotenv).text();

    expect(dotenv).toBe('ONIDEL_API_KEY=op://cloud/onidel/credential\n');
  },
);

test.skipIf(process.getuid?.() === 0 && !Bun.which('setpriv') && !process.env['CI'])(
  'it completes env on a second run after a failed env write',
  async () => {
    const ctx = await setupTest();

    createStubBin(ctx.stubDirectory, 'ssh', {
      answers: [{ args: [], stdout: '    server: https://127.0.0.1:6443\n' }],
    });

    createStubKubeconfigOp(ctx.stubDirectory, ctx);

    await writeFile(ctx.dotenv, 'ONIDEL_API_KEY=op://cloud/onidel/credential\n');
    await chmod(ctx.dotenv, 0o444);

    const first = await runBashScript({
      ...ctx,
      args: [],
      script: ctx.modeBound,
      commands: [...ctx.commands, ...ctx.modeBoundCommands],
    });

    const firstCalls = readStubCalls(ctx.stubDirectory).length;

    // the arrangement: the first run stored the kubeconfig and failed on .env
    expect(first.stderr).toBe('scripts/connect-k3s.sh: line 23: .env: Permission denied\n');

    await chmod(ctx.dotenv, 0o644);

    const result = await runBashScript({ ...ctx, args: [] });

    expect(result).toStrictEqual({
      exitCode: 0,
      stdout: 'stored op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml; run: bun run up -- --yes\n',
      stderr: '',
    });

    expect(
      readStubCalls(ctx.stubDirectory)
        .slice(firstCalls)
        .map((call) => ({ name: call.name, argv: call.argv })),
    ).toStrictEqual([
      { name: 'ssh', argv: ['root@geoffcloud', 'cat', '/etc/rancher/k3s/k3s.yaml'] },
      { name: 'op', argv: ['item', 'get', 'k3s-kubeconfig', '--vault', 'cloud-deploy'] },
      {
        name: 'op',
        argv: [
          'document',
          'edit',
          'k3s-kubeconfig',
          '--vault',
          'cloud-deploy',
          '--file-name',
          'kubeconfig.yaml',
          '-',
        ],
      },
    ]);

    const document = await Bun.file(ctx.document).text();

    expect(document).toBe('    server: https://geoffcloud:6443\n');

    const dotenv = await Bun.file(ctx.dotenv).text();

    expect(dotenv).toBe(
      'ONIDEL_API_KEY=op://cloud/onidel/credential\n\n# k3s API over the tailnet (#6)\nK3S_KUBECONFIG=op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml\n',
    );
  },
);
