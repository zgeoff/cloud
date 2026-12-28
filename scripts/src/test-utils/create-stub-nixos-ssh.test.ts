import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createGitCommit, readGitEnv, readGitHead, runGit } from '@zgeoff/testing/git';
import { toShellArg } from '../../to-shell-arg.ts';
import { buildMockSwitchCalls } from './build-mock-switch-calls.ts';
import { createStubNixosSsh } from './create-stub-nixos-ssh.ts';

function setupTest() {
  const temp = createTempDir('create-stub-nixos-ssh-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: [],
    env: {},
  };
}

test('it gives each answer of a command in order, then the last one again', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    answers: { pool: [{ stdout: 'first\n' }, { stdout: 'second\n', exitCode: 1 }] },
  });

  const pool = String.raw`ssh -o BatchMode=yes root@100.64.0.7 "sysctl -n vm.nr_hugepages; sed -n 's/^vm\\.nr_hugepages=//p' /etc/sysctl.d/60-nixos.conf"`;

  await writeFile(ctx.script, `${pool}\n${pool}\n${pool}\n`);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 1, stdout: 'first\nsecond\nsecond\n', stderr: '' });
});

test('it records what arrives on stdin', async () => {
  const ctx = setupTest();

  const ssh = createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@other.test',
    answers: { readRunningManifest: { stdout: 'manifest\n' } },
  });

  await writeFile(
    ctx.script,
    "echo script | ssh -o BatchMode=yes root@other.test 'bash -s -- /run/current-system'\n",
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'manifest\n', stderr: '' });
  expect(ssh.readCalls().map((call) => call.stdin)).toStrictEqual(['script\n']);
});

test("it answers the copy of impd's database for the commit it was given alone", async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    answers: { copyDatabase: { commit: '0123456789abcdef', stdout: 'copied\n' } },
  });

  await writeFile(
    ctx.script,
    'ssh -o BatchMode=yes root@100.64.0.7 "copy-impd-db-host pre-0123456"\nssh -o BatchMode=yes root@100.64.0.7 "copy-impd-db-host pre-fedcba9" 2> /dev/null\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 97, stdout: 'copied\n', stderr: '' });
});

test('it refuses a command the test named no answer for', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { answers: {} });

  await writeFile(ctx.script, 'ssh -o BatchMode=yes root@100.64.0.7 true\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: ssh -o BatchMode=yes root@100.64.0.7 true\n',
  });
});

test('it leaves the tag alone on a call that is no activation', async () => {
  const ctx = setupTest();
  const repository = join(ctx.tempDirectory, 'repository');
  const gitEnv = readGitEnv(join(ctx.tempDirectory, 'home'));

  await runGit(ctx.tempDirectory, gitEnv, ['init', '-q', '-b', 'main', repository]);
  await runGit(repository, gitEnv, ['config', 'maintenance.auto', 'false']);

  const commit = await createGitCommit(repository, gitEnv, {});

  createStubNixosSsh(ctx.stubDirectory, {
    answers: { access: {} },
    tagMovedAtActivation: { repository: join(repository, '.git'), commit },
  });

  await writeFile(ctx.script, 'ssh -o BatchMode=yes root@100.64.0.7 true\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const tags = await runGit(repository, gitEnv, ['tag', '--list']);

  expect(tags).toBe('');
});

test('it leaves the tag alone on an activation it has no answer for', async () => {
  const ctx = setupTest();
  const repository = join(ctx.tempDirectory, 'repository');
  const gitEnv = readGitEnv(join(ctx.tempDirectory, 'home'));

  await runGit(ctx.tempDirectory, gitEnv, ['init', '-q', '-b', 'main', repository]);
  await runGit(repository, gitEnv, ['config', 'maintenance.auto', 'false']);

  const commit = await createGitCommit(repository, gitEnv, {});

  createStubNixosSsh(ctx.stubDirectory, {
    answers: { access: {}, activate: { commit, stderr: 'activated\n' } },
    tagMovedAtActivation: { repository: join(repository, '.git'), commit },
  });

  await writeFile(
    ctx.script,
    'ssh -o BatchMode=yes root@100.64.0.7 true\nssh -o BatchMode=yes root@100.64.0.7 "x activate-system y"\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: ssh -o BatchMode=yes root@100.64.0.7 x activate-system y\n',
  });

  const tags = await runGit(repository, gitEnv, ['tag', '--list']);

  expect(tags).toBe('');
});

test('it moves the tag as an answered activation arrives, and gives its answer', async () => {
  const ctx = setupTest();
  const repository = join(ctx.tempDirectory, 'repository');
  const gitEnv = readGitEnv(join(ctx.tempDirectory, 'home'));

  await runGit(ctx.tempDirectory, gitEnv, ['init', '-q', '-b', 'main', repository]);
  await runGit(repository, gitEnv, ['config', 'maintenance.auto', 'false']);

  const commit = await createGitCommit(repository, gitEnv, {});

  createStubNixosSsh(ctx.stubDirectory, {
    answers: { activate: { commit, stdout: 'activating\n', stderr: 'activated\n', exitCode: 4 } },
    tagMovedAtActivation: { repository: join(repository, '.git'), commit },
  });

  const calls = buildMockSwitchCalls({ host: 'root@100.64.0.7', home: '', nixImage: '' });
  const activation = calls.activation(commit).map((arg) => toShellArg(arg));

  await writeFile(ctx.script, `${activation.join(' ')}\n`);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 4, stdout: 'activating\n', stderr: 'activated\n' });

  const tagged = await runGit(repository, gitEnv, ['rev-parse', 'refs/tags/deployed/host']);
  const head = await readGitHead(repository, gitEnv);

  expect(tagged.trim()).toBe(head);
});

test('it answers an activation handed the textfile folder it was given', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    textfileDir: '/var/lib/moved-textfile',
    answers: { activate: { commit: 'abc', stdout: 'activated\n' } },
  });

  const calls = buildMockSwitchCalls({
    host: 'root@100.64.0.7',
    home: '',
    nixImage: '',
    textfileDir: '/var/lib/moved-textfile',
  });

  const activation = calls.activation('abc').map((arg) => toShellArg(arg));

  await writeFile(ctx.script, `${activation.join(' ')}\n`);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'activated\n', stderr: '' });
});
