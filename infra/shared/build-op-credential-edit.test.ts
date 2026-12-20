import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildOpCredentialEdit } from './build-op-credential-edit.ts';

test('it writes the item back with the new credential and every other field as it was', async () => {
  const ctx = await setupTest();

  const run = ctx.runEdit(ctx.template, {});

  const written = await ctx.readWritten();

  const parsed: unknown = JSON.parse(written);

  expect({
    exitCode: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
    written: parsed,
  }).toStrictEqual({
    exitCode: 0,
    output: '',
    written: {
      ...ctx.item,
      fields: [ctx.item.fields[0], { ...ctx.item.fields[1], value: 'new-key' }, ctx.item.fields[2]],
    },
  });
});

test('it keeps the key out of the arguments of op', async () => {
  const ctx = await setupTest();

  ctx.runEdit(ctx.template, {});

  const args = await ctx.readArgs();

  expect(args).toStrictEqual(
    'item get grafana-mcp --vault agents --format json\nitem edit grafana-mcp --vault agents\n',
  );
});

test('it writes nothing when op cannot read the item', async () => {
  const ctx = await setupTest();

  const run = ctx.runEdit(ctx.template, { FAKE_OP_GET_FAILS: '1' });

  const args = await ctx.readArgs();

  expect({
    failed: run.exitCode !== 0,
    output: run.stdout.toString() + run.stderr.toString(),
    args,
  }).toStrictEqual({
    failed: true,
    output: '',
    args: 'item get grafana-mcp --vault agents --format json\n',
  });
});

test('it writes nothing when the item has no credential field', async () => {
  const ctx = await setupTest();

  await ctx.setItem({ ...ctx.item, fields: [ctx.item.fields[0]] });

  const run = ctx.runEdit(ctx.template, {});

  const args = await ctx.readArgs();

  expect({
    failed: run.exitCode !== 0,
    output: run.stdout.toString() + run.stderr.toString(),
    args,
  }).toStrictEqual({
    failed: true,
    output: '',
    args: 'item get grafana-mcp --vault agents --format json\n',
  });
});

async function setupTest() {
  const item = {
    id: 'abc',
    title: 'grafana-mcp',
    category: 'API_CREDENTIAL',
    fields: [
      { id: 'username', type: 'STRING', label: 'username', value: 'viewer' },
      { id: 'credential', type: 'CONCEALED', label: 'credential', value: 'old-key' },
      { id: 'link', type: 'URL', label: 'link', value: 'https://example.invalid' },
    ],
  };

  const template = '{"fields":[{"id":"credential","type":"CONCEALED","value":"new-key"}]}';

  const directory = await mkdtemp(join(tmpdir(), 'op-credential-edit-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  // a stand-in for op that answers item get with the item and records what item edit receives
  await writeFile(join(directory, 'item.json'), JSON.stringify(item));
  await writeFile(join(directory, 'args'), '');

  await writeFile(
    join(directory, 'op'),
    [
      '#!/usr/bin/env bash',
      `echo "$*" >> '${join(directory, 'args')}'`,
      'if [ "$2" = get ]; then',
      '  if [ -n "$FAKE_OP_GET_FAILS" ]; then echo "op failed: $*" >&2; exit 1; fi',
      `  cat '${join(directory, 'item.json')}'; exit 0`,
      'fi',
      `cat > '${join(directory, 'written.json')}'`,
      '',
    ].join('\n'),
  );

  await chmod(join(directory, 'op'), 0o755);

  const command = buildOpCredentialEdit({ item: 'grafana-mcp', vault: 'agents' });

  return {
    item,
    template,
    setItem: (replacement: unknown) =>
      writeFile(join(directory, 'item.json'), JSON.stringify(replacement)),
    runEdit: (stdin: string, environment: Record<string, string>) =>
      Bun.spawnSync(['sh', '-c', command], {
        env: { PATH: `${directory}:/usr/bin:/bin`, ...environment },
        stdin: Buffer.from(stdin),
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    readWritten: () => readFile(join(directory, 'written.json'), 'utf8'),
    readArgs: () => readFile(join(directory, 'args'), 'utf8'),
  };
}
