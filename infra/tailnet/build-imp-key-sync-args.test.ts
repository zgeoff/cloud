import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { output, secret } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildImpKeySyncArgs } from './build-imp-key-sync-args.ts';

test('it runs op with no key in its arguments and the key in an item template on its stdin', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({});

  expect({
    exitCode: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
    opCall: await ctx.readOpCall(),
  }).toStrictEqual({
    exitCode: 0,
    output: '',
    opCall:
      'args=item edit imp-tailscale-authkey --vault cloud stdin={"fields":[{"id":"credential","type":"CONCEALED","value":"tskey-auth-example"}]}\n',
  });
});

test('it fails with its own message and prints none of what an op that cannot write the item prints', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({ FAKE_OP_FAILS: '1' });

  expect({
    exitCode: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'imp-key-to-1password: op could not write the imp-tailscale-authkey item in the cloud vault\n',
  });
});

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'imp-key-sync-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  // a stand-in for op that records its arguments and stdin, and echoes its stdin on a failure
  await writeFile(
    join(directory, 'op'),
    [
      '#!/usr/bin/env bash',
      'input="$(cat)"',
      `echo "args=$* stdin=$input" > '${join(directory, 'op-call')}'`,
      'if [ -n "$FAKE_OP_FAILS" ]; then echo "op failed: $input"; echo "op failed: $input" >&2; exit 1; fi',
      '',
    ].join('\n'),
  );

  await chmod(join(directory, 'op'), 0o755);

  const args = buildImpKeySyncArgs({ key: secret('tskey-auth-example'), keyID: output('1') });

  const stdin = await resolveOutput(args.stdin);

  return {
    runCreate: (environment: Record<string, string>) =>
      Bun.spawnSync(['bash', '-c', String(args.create)], {
        env: { PATH: `${directory}:/usr/bin:/bin`, ...environment },
        stdin: Buffer.from(stdin),
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    readOpCall: () => readFile(join(directory, 'op-call'), 'utf8'),
  };
}
