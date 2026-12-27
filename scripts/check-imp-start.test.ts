import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockSwitchCalls } from './src/test-utils/build-mock-switch-calls.ts';
import { createStubImpHost } from './src/test-utils/create-stub-imp-host.ts';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';
import { readSwitchCalls } from './src/test-utils/read-switch-calls.ts';

function setupTest() {
  const temp = createTempDir('check-imp-start-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-imp-start.sh'),
    args: ['root@geoffcloud'],
    commands: ['bash', 'dirname', 'jq', 'sh', 'timeout'],
    env: {},
  };
}

test('it passes when impd starts an imp, runs a command in it and removes it', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@geoffcloud', answers: { startImp: [{}] } });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it fails with the reason when impd cannot start the imp', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@geoffcloud',
    answers: { startImp: [{ stderr: 'impz: the VM did not start\n', exitCode: 1 }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "impz: the VM did not start\nimpd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind in impz's list\n",
  });
});

test('it still boots an imp on the agent image while nixie is stopped', async () => {
  const ctx = setupTest();
  const host = createStubImpHost(ctx.stubDirectory, { impz: 'new|rm|exec) exit 0 ;;' });

  const result = await runBashScript({ ...ctx, args: [...ctx.args, '--agent'] });

  expect(result.exitCode).toBe(0);

  expect(host.readImpzCalls()).toContain(
    'new switch-check-1700000000 --image agent --memory 512 --policy none --no-backup',
  );
});

test('it fails when nixie names no fetch image', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [{ args: [], stdout: '{"fetch":{}}\n' }] });

  const result = await runBashScript(ctx);

  expect(result).toMatchObject({
    exitCode: 1,
    stderr: "cannot read an image to start an imp on from nixie's sandbox manifest\n",
  });
});

test.each([
  {
    release: 'an impz with new and rm, as a fixed imp',
    names: 'new|rm',
    start: 'new',
    memory: '--memory 192',
    remove: 'rm',
  },
  {
    release: 'an impz with create and remove, as an elastic imp that can boot off a full pool',
    names: 'create|remove',
    start: 'create',
    memory: '--memory 192 --max-memory 320',
    remove: 'remove',
  },
])('it starts and removes the imp with $release', async (row) => {
  const ctx = setupTest();
  const host = createStubImpHost(ctx.stubDirectory, { impz: `${row.names}|exec) exit 0 ;;` });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(host.readImpzCalls()).toStrictEqual([
    'create --help',
    `${row.start} switch-check-1700000000 --image nixie-fetch-0123456789ab ${row.memory} --policy none --no-backup`,
    'exec switch-check-1700000000 -- true',
    `${row.remove} switch-check-1700000000`,
  ]);
});

test('it fails and removes the imp when its command never ends', async () => {
  const ctx = setupTest();

  const host = createStubImpHost(ctx.stubDirectory, {
    impz: 'new|rm) exit 0 ;; exec) exec sleep 60 ;;',
  });

  // the script's limit of 30 s, cut to 0.1 s
  const script = await Bun.file(ctx.script).text();

  const quick = join(ctx.tempDirectory, 'check-imp-start.sh');

  await Bun.write(quick, script.replaceAll('timeout -k 5 30 ', 'timeout -k 5 0.1 '));

  await Bun.write(
    join(ctx.tempDirectory, 'switch-target.sh'),
    Bun.file(join(import.meta.dir, 'switch-target.sh')),
  );

  const result = await runBashScript({
    ...ctx,
    script: quick,
    commands: [...ctx.commands, 'sleep'],
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "impd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind in impz's list\n",
  });

  expect(host.readImpzCalls()).toStrictEqual([
    'create --help',
    'new switch-check-1700000000 --image nixie-fetch-0123456789ab --memory 192 --policy none --no-backup',
    'exec switch-check-1700000000 -- true',
    'rm switch-check-1700000000',
  ]);
});

test("it starts the home server's imp on the agent image with 512 MiB and reads no nixie manifest", async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    target: 'geoffcloud-home',
    answers: {},
  });

  const result = await runBashScript({
    ...ctx,
    args: ['root@home.test'],
    env: { SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const calls = buildMockSwitchCalls({
    host: 'root@home.test',
    home: '',
    nixImage: '',
    target: 'geoffcloud-home',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([calls.startImp]);
});

test.each([
  '{"fetch":{"name":"nixie-fetch-0123456789ab"}}',
  '{"model":"oven/bun:latest"}',
  `{"model":"oven/bun:.broken@sha256:${'a'.repeat(64)}"}`,
  `{"model":"oven/bun:1@sha256:${'a'.repeat(64)}\\n"}`,
  `{"model":"other/bun:1@sha256:${'a'.repeat(64)}"}`,
])('it rejects an invalid v2 guest %s', async (stdout) => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [{ args: [], stdout }] });

  const result = await runBashScript({ ...ctx, args: [...ctx.args, '--v2'] });

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe("cannot read the v2 model guest from nixie's sandbox manifest\n");
});
