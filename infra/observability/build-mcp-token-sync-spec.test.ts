import { expect, onTestFinished, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { output, secret } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { buildMCPTokenSyncSpec } from './build-mcp-token-sync-spec.ts';

test('it copies the key from stdin, does nothing on an update, is replaced for a new token, and logs only stderr', async () => {
  const tokenID = output('1:7');
  const key = secret('glsa_example');
  const spec = buildMCPTokenSyncSpec({ tokenID, key });

  expect({
    ...spec,
    args: { ...spec.args, stdin: await resolveOutput(spec.args.stdin) },
  }).toStrictEqual({
    args: {
      create: expect.any(String),
      stdin: '{"fields":[{"id":"credential","type":"CONCEALED","value":"glsa_example"}]}',
      update: ':',
      triggers: [tokenID],
      logging: 'stderr',
    },
    options: { replaceOnChanges: ['triggers'] },
  });
});

test('it fails with a message and calls no op when GRAFANA_MCP_OP_TOKEN is unset', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({});

  expect({
    exitCode: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
    opCalls: await ctx.readOpCalls(),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'grafana-mcp-token-to-1password: GRAFANA_MCP_OP_TOKEN is unset, so the new token cannot be copied to the agents vault; set it as docs/runbooks/observe.md#rotate-or-recover-grafanas-mcp-token describes, then apply again\n',
    opCalls: '',
  });
});

test('it writes the key to the credential field of the agents grafana-mcp item and keeps its other fields', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({ GRAFANA_MCP_OP_TOKEN: 'writer-token' });

  const written = await ctx.readWritten();

  const parsed: unknown = JSON.parse(written);

  expect({
    exitCode: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
    written: parsed,
  }).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: '',
    written: {
      ...ctx.item,
      fields: [{ ...ctx.item.fields[0], value: 'glsa_example' }, ctx.item.fields[1]],
    },
  });
});

test('it reads and writes the item with the GRAFANA_MCP_OP_TOKEN token and keeps the key out of the arguments of op', async () => {
  const ctx = await setupTest();

  ctx.runCreate({ GRAFANA_MCP_OP_TOKEN: 'writer-token' });

  const opCalls = await ctx.readOpCalls();

  expect(opCalls).toStrictEqual(
    'token=writer-token args=item get grafana-mcp --vault agents --format json\n' +
      'token=writer-token args=item edit grafana-mcp --vault agents\n',
  );
});

test.each([
  ['cannot write the item', { FAKE_OP_FAILS: '1' }],
  ['cannot read the item', { FAKE_OP_GET_FAILS: '1' }],
])(
  'it fails with its own message and prints none of the output of an op that %s',
  async (_title, environment) => {
    const ctx = await setupTest();

    const run = ctx.runCreate({ GRAFANA_MCP_OP_TOKEN: 'writer-token', ...environment });

    expect({
      exitCode: run.exitCode,
      stdout: run.stdout.toString(),
      stderr: run.stderr.toString(),
    }).toStrictEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'grafana-mcp-token-to-1password: op could not write the grafana-mcp item in the agents vault\n',
    });
  },
);

test('it prints neither the key nor the writer token when the shell inherits tracing', async () => {
  const ctx = await setupTest();

  const run = ctx.runCreate({ GRAFANA_MCP_OP_TOKEN: 'writer-token', SHELLOPTS: 'xtrace' });

  expect({
    exitCode: run.exitCode,
    printsKey: run.stderr.toString().includes('glsa_example'),
    printsWriterToken: run.stderr.toString().includes('writer-token'),
    printsOldKey: run.stderr.toString().includes('old-key'),
  }).toStrictEqual({
    exitCode: 0,
    printsKey: false,
    printsWriterToken: false,
    printsOldKey: false,
  });
});

async function setupTest() {
  const item = {
    id: 'abc',
    title: 'grafana-mcp',
    category: 'API_CREDENTIAL',
    fields: [
      { id: 'credential', type: 'CONCEALED', label: 'credential', value: 'old-key' },
      { id: 'link', type: 'URL', label: 'link', value: 'https://example.invalid' },
    ],
  };

  const directory = await mkdtemp(join(tmpdir(), 'mcp-token-sync-'));

  const opCalls = join(directory, 'op-calls');
  const written = join(directory, 'written.json');

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  // a stand-in for op that answers item get with the item, records its token and arguments, saves
  // what item edit receives, and echoes its arguments on a failure
  await writeFile(join(directory, 'item.json'), JSON.stringify(item));
  await writeFile(opCalls, '');

  await writeFile(
    join(directory, 'op'),
    [
      '#!/usr/bin/env bash',
      `echo "token=$OP_SERVICE_ACCOUNT_TOKEN args=$*" >> '${opCalls}'`,
      'if [ "$2" = get ]; then',
      '  if [ -n "$FAKE_OP_GET_FAILS" ]; then echo "op failed: $*"; echo "op failed: $*" >&2; exit 1; fi',
      `  cat '${join(directory, 'item.json')}'; exit 0`,
      'fi',
      'if [ -n "$FAKE_OP_FAILS" ]; then echo "op failed: $*"; echo "op failed: $*" >&2; exit 1; fi',
      `cat > '${written}'`,
      '',
    ].join('\n'),
  );

  await chmod(join(directory, 'op'), 0o755);

  const spec = buildMCPTokenSyncSpec({ tokenID: output('1:7'), key: output('glsa_example') });

  const stdin = await resolveOutput(spec.args.stdin);

  expect(spec.args.create).toBeTypeOf('string');

  return {
    item,
    runCreate: (environment: Record<string, string>) =>
      Bun.spawnSync(['bash', '-c', typeof spec.args.create === 'string' ? spec.args.create : ''], {
        env: {
          PATH: `${directory}:/usr/bin:/bin`,
          OP_SERVICE_ACCOUNT_TOKEN: 'deploy-token',
          ...environment,
        },
        stdin: Buffer.from(stdin),
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    readOpCalls: () => readFile(opCalls, 'utf8'),
    readWritten: () => readFile(written, 'utf8'),
  };
}
