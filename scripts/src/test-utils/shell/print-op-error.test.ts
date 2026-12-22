import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../run-bash-script.ts';

// the script's last line prints only when print_op_error returns in place of exiting
async function setupTest() {
  const temp = createTempDir('print-op-error-');
  const script = join(temp.path, 'run.sh');

  await writeFile(script, 'source "$1"\nshift\nprint_op_error "$@"\necho after\n');

  return {
    printOpError: (...args: readonly string[]) =>
      runBashScript({
        script,
        args: [join(import.meta.dir, 'print-op-error.sh'), ...args],
        stubDirectory: join(temp.path, 'bin'),
        tempDirectory: temp.path,
        commands: [],
        env: {},
      }),
  };
}

test('it prints ops missing vault line and exits 1', async () => {
  const ctx = await setupTest();
  const result = await ctx.printOpError('missing-vault', 'cloud');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 "cloud" isn\'t a vault in this account. Specify the vault with its ID or name.\n',
  });
});

test('it prints ops missing item line and exits 1', async () => {
  const ctx = await setupTest();
  const result = await ctx.printOpError('missing-item', 'kubeconfig', 'cloud');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 "kubeconfig" isn\'t an item in the "cloud" vault. Specify the item with its UUID, name, or domain.\n',
  });
});

test('it prints ops unreadable secret line and exits 1', async () => {
  const ctx = await setupTest();

  const result = await ctx.printOpError(
    'unreadable-secret',
    'op://cloud/dns-token/credential',
    'cloud',
    'dns-token',
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud/dns-token/credential: could not get item cloud/dns-token: "dns-token" isn\'t an item in the "cloud" vault.\n',
  });
});

test('it prints ops rate limit line and exits 1', async () => {
  const ctx = await setupTest();
  const result = await ctx.printOpError('rate-limit');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests.\n",
  });
});

test('it fails closed with exit 97 on an unknown error', async () => {
  const ctx = await setupTest();
  const result = await ctx.printOpError('missing-field', 'x');

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: print_op_error missing-field x\n',
  });
});

test('it fails closed with exit 97 on a wrong argument count', async () => {
  const ctx = await setupTest();
  const result = await ctx.printOpError('missing-vault');

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: print_op_error missing-vault\n',
  });
});
