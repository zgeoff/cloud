import { expect, test } from 'bun:test';
import { toPipedStdinArgv } from '../../to-piped-stdin-argv.ts';
import { buildStubOp } from './build-stub-op.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it lists a vault’s items as op’s item JSON', async () => {
  const op = buildStubOp({ vaults: { cloud: { 'atc-daemon-token': 'fixture-bearer' } } });
  const stub = buildStubRunner(op.answer);

  const result = await stub.run(['op', 'item', 'list', '--vault', 'cloud', '--format', 'json']);

  expect(JSON.parse(result.stdout.toString())).toStrictEqual([
    {
      id: 'fixture-item-id',
      title: 'atc-daemon-token',
      version: 1,
      vault: { id: 'fixture-vault-id', name: 'cloud' },
      category: 'API_CREDENTIAL',
    },
  ]);
});

test('it saves the credential of an item created from stdin, and reads it back with a newline', async () => {
  const op = buildStubOp({ vaults: { cloud: {} } });
  const stub = buildStubRunner(op.answer);

  await stub.run(
    toPipedStdinArgv(['op', 'item', 'create', '--vault', 'cloud', '-', '--format', 'json']),
    {
      stdin: Buffer.from(
        '{"title":"atc-daemon-token","category":"API_CREDENTIAL","fields":[{"id":"credential","type":"CONCEALED","label":"credential","value":"fixture-bearer"}]}',
      ),
    },
  );

  const read = await stub.run(['op', 'read', 'op://cloud/atc-daemon-token/credential']);

  expect(op.vaults).toStrictEqual({ cloud: { 'atc-daemon-token': 'fixture-bearer' } });
  expect(read.stdout.toString()).toBe('fixture-bearer\n');
});

test('it fails op’s way for a vault that does not exist', async () => {
  const stub = buildStubRunner(buildStubOp({ vaults: {} }).answer);

  const result = await stub.run(['op', 'vault', 'get', 'missing', '--format', 'json']);

  expect(result.exitCode).toBe(1);

  expect(result.stderr.toString()).toBe(
    `[ERROR] 2026/10/07 12:00:00 "missing" isn't a vault in this account. Specify the vault with its ID or name.\n`,
  );
});

test('it fails a read of a missing item op’s way', async () => {
  const stub = buildStubRunner(buildStubOp({ vaults: { cloud: {} } }).answer);

  const result = await stub.run(['op', 'read', 'op://cloud/atc-daemon-token/credential']);

  expect(result.exitCode).toBe(1);

  expect(result.stderr.toString()).toBe(
    `[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud/atc-daemon-token/credential: could not get item cloud/atc-daemon-token: "atc-daemon-token" isn't an item in the "cloud" vault.\n`,
  );
});

test('it fails the call the scenario names as a rate-limited op does, and saves nothing', async () => {
  const op = buildStubOp({ vaults: { cloud: {} }, failAt: 'item-create' });
  const stub = buildStubRunner(op.answer);

  const result = await stub.run(
    toPipedStdinArgv(['op', 'item', 'create', '--vault', 'cloud', '-', '--format', 'json']),
    {
      stdin: Buffer.from('{"title":"atc-daemon-token","fields":[]}'),
    },
  );

  expect(result.exitCode).toBe(1);

  expect(result.stderr.toString()).toStartWith(
    '[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests',
  );

  expect(op.vaults).toStrictEqual({ cloud: {} });
});

test('it records the service account token each call ran with', async () => {
  const op = buildStubOp({ vaults: { cloud: {} } });
  const stub = buildStubRunner(op.answer);

  await stub.run(['op', 'vault', 'get', 'cloud', '--format', 'json'], {
    env: { OP_SERVICE_ACCOUNT_TOKEN: 'ops_fixture' },
  });

  await stub.run(['op', 'vault', 'get', 'cloud', '--format', 'json']);

  expect(op.tokensSeen).toStrictEqual(['ops_fixture', undefined]);
});

test('it stores a document created from stdin, and reads its file back with no newline', async () => {
  const op = buildStubOp({ vaults: { nixie: {} } });
  const stub = buildStubRunner(op.answer);

  await stub.run(
    toPipedStdinArgv([
      'op',
      'document',
      'create',
      '--vault',
      'nixie',
      '--title',
      'fixture-kubeconfig',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
    { stdin: Buffer.from('apiVersion: v1\n') },
  );

  const read = await stub.run([
    'op',
    'read',
    '--no-newline',
    'op://nixie/fixture-kubeconfig/kubeconfig.yaml',
  ]);

  expect(read.stdout.toString()).toBe('apiVersion: v1\n');
});

test('it replaces the file of a document that an edit names', async () => {
  const op = buildStubOp({ vaults: { nixie: { 'fixture-kubeconfig': 'old\n' } } });
  const stub = buildStubRunner(op.answer);

  const result = await stub.run(
    toPipedStdinArgv([
      'op',
      'document',
      'edit',
      'fixture-kubeconfig',
      '--vault',
      'nixie',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ]),
    { stdin: Buffer.from('new\n') },
  );

  expect(result.exitCode).toBe(0);
  expect(op.vaults).toStrictEqual({ nixie: { 'fixture-kubeconfig': 'new\n' } });
});

test('it fails an item get of a missing item op’s way', async () => {
  const stub = buildStubRunner(buildStubOp({ vaults: { nixie: {} } }).answer);

  const result = await stub.run([
    'op',
    'item',
    'get',
    'fixture-kubeconfig',
    '--vault',
    'nixie',
    '--format',
    'json',
  ]);

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 1,
    stderr:
      '[ERROR] 2026/10/07 12:00:00 "fixture-kubeconfig" isn\'t an item in the "nixie" vault. Specify the item with its UUID, name, or domain.\n',
  });
});

test('it refuses a document from a stdin that is not a pipe, and saves nothing', async () => {
  const op = buildStubOp({ vaults: { nixie: { 'fixture-kubeconfig': 'old\n' } } });
  const stub = buildStubRunner(op.answer);

  const result = await stub.run(
    [
      'op',
      'document',
      'edit',
      'fixture-kubeconfig',
      '--vault',
      'nixie',
      '--file-name',
      'kubeconfig.yaml',
      '-',
    ],
    { stdin: Buffer.from('new\n') },
  );

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 1,
    stderr: '[ERROR] 2026/10/07 12:00:00 expected data on stdin but none found\n',
  });

  expect(op.vaults).toStrictEqual({ nixie: { 'fixture-kubeconfig': 'old\n' } });
});

test('it leaves a call to op it does not model to the next handler', async () => {
  const stub = buildStubRunner(buildStubOp({ vaults: {} }).answer);

  const result = await stub.run(['op', 'item', 'delete', 'atc-daemon-token']);

  expect(result.exitCode).toBe(97);
});
