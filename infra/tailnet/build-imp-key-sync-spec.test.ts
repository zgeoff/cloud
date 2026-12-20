import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSecret, output, secret } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildImpKeySyncSpec } from './build-imp-key-sync-spec.ts';

test('it writes the key to the credential field of the item, keeps its other fields, and keeps the key out of the arguments of op', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({});

  const written = await ctx.readWritten();

  const parsed: unknown = JSON.parse(written);

  const opArgs = await ctx.readOpArgs();

  expect({
    exitCode: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
    written: parsed,
    opArgs,
  }).toStrictEqual({
    exitCode: 0,
    output: '',
    written: {
      ...ctx.item,
      fields: [{ ...ctx.item.fields[0], value: 'tskey-auth-example' }, ctx.item.fields[1]],
    },
    opArgs:
      'item get imp-tailscale-authkey --vault cloud --format json\nitem edit imp-tailscale-authkey --vault cloud\n',
  });
});

test.each([
  ['cannot write the item', { FAKE_OP_FAILS: '1' }],
  ['cannot read the item', { FAKE_OP_GET_FAILS: '1' }],
])(
  'it fails with its own message and prints none of the output of an op that %s',
  async (_title, environment) => {
    const ctx = await setupTest();

    const run = ctx.runCreate(environment);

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
  },
);

test('it prints neither the key nor the old key when the shell inherits tracing', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({ SHELLOPTS: 'xtrace' });

  expect({
    exitCode: run.exitCode,
    printsKey: run.stderr.toString().includes('tskey-auth-example'),
    printsOldKey: run.stderr.toString().includes('old-key'),
  }).toStrictEqual({ exitCode: 0, printsKey: false, printsOldKey: false });
});

test('it is replaced for a new key, logs nothing, and keeps the key on stdin', async () => {
  const keyID = output('1');
  const spec = buildImpKeySyncSpec({ key: secret('tskey-auth-example'), keyID });

  expect({
    ...spec,
    args: { ...spec.args, stdin: await resolveOutput(spec.args.stdin) },
  }).toStrictEqual({
    args: {
      create: expect.toSatisfy((create: unknown) => typeof create === 'string'),
      stdin: '{"fields":[{"id":"credential","type":"CONCEALED","value":"tskey-auth-example"}]}',
      update: ':',
      triggers: [keyID],
      logging: 'none',
    },
    options: { replaceOnChanges: ['triggers'] },
  });
});

test('it marks the template on stdin as a secret', async () => {
  const spec = buildImpKeySyncSpec({ key: secret('tskey-auth-example'), keyID: output('1') });

  const isMarkedSecret = await isSecret(spec.args.stdin);

  expect(isMarkedSecret).toBe(true);
});

test('it calls no op on an update, so a change to the command alone writes nothing', async () => {
  const ctx = await setupTest();

  const run = ctx.runUpdate({});

  expect({
    exitCode: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
    opArgs: await ctx.readOpArgs(),
  }).toStrictEqual({ exitCode: 0, output: '', opArgs: '' });
});

async function setupTest() {
  const item = {
    id: 'abc',
    title: 'imp-tailscale-authkey',
    category: 'API_CREDENTIAL',
    fields: [
      { id: 'credential', type: 'CONCEALED', label: 'credential', value: 'old-key' },
      { id: 'note', type: 'STRING', label: 'note', value: 'impd nodes' },
    ],
  };

  const directory = await mkdtemp(join(tmpdir(), 'imp-key-sync-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  // a stand-in for op that answers item get with the item, records its arguments, saves what item
  // edit receives, and echoes its arguments on a failure
  await writeFile(join(directory, 'item.json'), JSON.stringify(item));
  await writeFile(join(directory, 'op-args'), '');

  await writeFile(
    join(directory, 'op'),
    [
      '#!/usr/bin/env bash',
      `echo "$*" >> '${join(directory, 'op-args')}'`,
      'if [ "$2" = get ]; then',
      '  if [ -n "$FAKE_OP_GET_FAILS" ]; then echo "op failed: $*"; echo "op failed: $*" >&2; exit 1; fi',
      `  cat '${join(directory, 'item.json')}'; exit 0`,
      'fi',
      'if [ -n "$FAKE_OP_FAILS" ]; then echo "op failed: $*"; echo "op failed: $*" >&2; exit 1; fi',
      `cat > '${join(directory, 'written.json')}'`,
      '',
    ].join('\n'),
  );

  await chmod(join(directory, 'op'), 0o755);

  const spec = buildImpKeySyncSpec({ key: secret('tskey-auth-example'), keyID: output('1') });

  const stdin = await resolveOutput(spec.args.stdin);

  const runCommand = (command: string, environment: Record<string, string>) =>
    Bun.spawnSync(['bash', '-c', command], {
      env: { PATH: `${directory}:/usr/bin:/bin`, ...environment },
      stdin: Buffer.from(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    });

  return {
    item,
    runCreate: (environment: Record<string, string>) => runCommand(spec.args.create, environment),
    runUpdate: (environment: Record<string, string>) => runCommand(spec.args.update, environment),
    readOpArgs: () => readFile(join(directory, 'op-args'), 'utf8'),
    readWritten: () => readFile(join(directory, 'written.json'), 'utf8'),
  };
}
