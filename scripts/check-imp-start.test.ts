import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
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

test.each([
  {
    release: 'an impz with new and rm, as a fixed imp',
    names: 'new|rm',
    start: 'new',
    memory: '--memory 512',
    remove: 'rm',
  },
  {
    release: 'an impz with create and remove, as an elastic imp that can boot off a full pool',
    names: 'create|remove',
    start: 'create',
    memory: '--memory 512 --max-memory 640',
    remove: 'remove',
  },
])('it starts and removes the imp with $release', async (row) => {
  const ctx = setupTest();
  const host = createStubImpHost(ctx.stubDirectory, { impz: `${row.names}|exec) exit 0 ;;` });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(host.readImpzCalls()).toStrictEqual([
    'create --help',
    `${row.start} switch-check-1700000000 --image nixie-model-guest-0123456789ab ${row.memory} --policy none --no-backup`,
    'exec switch-check-1700000000 -- true',
    `${row.remove} switch-check-1700000000`,
  ]);
});

test('it fails and removes the imp when its command never ends', async () => {
  const ctx = setupTest();

  const host = createStubImpHost(ctx.stubDirectory, {
    impz: 'new|rm) exit 0 ;; exec) exec sleep 60 ;;',
  });

  // The command's limit of 30 s, cut to 1 s. A cut to 0.1 s ended the stand-in impz before it
  // logged its call on a busy CI runner, and the limits on new and rm stay at 30 s for that reason.
  const script = await Bun.file(ctx.script).text();

  const quickScript = script.replace('timeout -k 5 30 impz exec ', 'timeout -k 5 1 impz exec ');

  invariant(quickScript !== script, "the script's limit on impz exec changed its form");

  const quick = join(ctx.tempDirectory, 'check-imp-start.sh');

  await Bun.write(quick, quickScript);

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
    'new switch-check-1700000000 --image nixie-model-guest-0123456789ab --memory 512 --policy none --no-backup',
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

  const result = await runBashScript(ctx);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe("cannot read the v2 model guest from nixie's sandbox manifest\n");
});
