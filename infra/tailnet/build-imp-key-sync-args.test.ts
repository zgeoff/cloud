import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { output, secret } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildImpKeySyncArgs } from './build-imp-key-sync-args.ts';

test('it runs op with no key in its arguments and the key in an item template on its stdin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'imp-key-sync-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  await writeFile(
    join(directory, 'op'),
    [
      '#!/usr/bin/env bash',
      `echo "args=$* stdin=$(cat)" > '${join(directory, 'op-call')}'`,
      '',
    ].join('\n'),
  );

  await chmod(join(directory, 'op'), 0o755);

  const args = buildImpKeySyncArgs({ key: secret('tskey-auth-example'), keyID: output('1') });

  const stdin = await resolveOutput(args.stdin);

  const run = Bun.spawnSync(['bash', '-c', String(args.create)], {
    env: { PATH: `${directory}:/usr/bin:/bin` },
    stdin: Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });

  expect({
    exitCode: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
    opCall: await readFile(join(directory, 'op-call'), 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    output: '',
    opCall:
      'args=item edit imp-tailscale-authkey --vault cloud stdin={"fields":[{"id":"credential","type":"CONCEALED","value":"tskey-auth-example"}]}\n',
  });
});
