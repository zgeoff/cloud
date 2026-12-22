import { expect, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../run-bash-script.ts';

// writes the stand-in into the test's bin folder, which is the PATH of every call to it
async function setupTest() {
  const temp = createTempDir('create-stub-kubectl-');
  const stubDirectory = join(temp.path, 'bin');
  const store = join(temp.path, 'store');
  const calls = join(temp.path, 'calls');
  const createScript = join(temp.path, 'create.sh');
  const callScript = join(temp.path, 'call.sh');

  await writeFile(createScript, 'source "$1"\ncreate_stub_kubectl "$2" "$3" "$4"\n');
  await writeFile(callScript, 'kubectl "$@"\n');

  const created = await runBashScript({
    script: createScript,
    args: [join(import.meta.dir, 'create-stub-kubectl.sh'), stubDirectory, store, calls],
    stubDirectory,
    tempDirectory: temp.path,
    commands: ['cat', 'chmod'],
    env: {},
  });

  expect(created).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  return {
    store,
    runKubectl: (args: readonly string[], stdin = '') =>
      runBashScript({
        script: callScript,
        args,
        stdin,
        stubDirectory,
        tempDirectory: temp.path,
        commands: ['bash', 'cat', 'flock', 'jq', 'mkdir', 'mv', 'rm'],
        env: {},
      }),
    readCalls: () => Bun.file(calls).text(),
    readLease: async () => {
      const lease: unknown = await Bun.file(join(store, 'example-ns/example-lease.json')).json();

      return lease;
    },
  };
}

test('it creates a lease at resource version 1 and gets it', async () => {
  const ctx = await setupTest();

  const created = await ctx.runKubectl(
    ['--request-timeout=30s', 'create', '--filename', '-'],
    '{"apiVersion":"coordination.k8s.io/v1","kind":"Lease","metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{"holderIdentity":"example-holder"}}',
  );

  const read = await ctx.runKubectl([
    '--request-timeout=30s',
    '--namespace',
    'example-ns',
    'get',
    'lease',
    'example-lease',
    '--output',
    'json',
  ]);

  const lease: unknown = JSON.parse(read.stdout);

  const calls = await ctx.readCalls();

  expect(created).toStrictEqual({
    exitCode: 0,
    stdout: 'lease.coordination.k8s.io/example-lease created\n',
    stderr: '',
  });

  expect({ ...read, stdout: lease }).toStrictEqual({
    exitCode: 0,
    stdout: {
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'example-ns', name: 'example-lease', resourceVersion: '1' },
      spec: { holderIdentity: 'example-holder' },
    },
    stderr: '',
  });

  expect(calls).toBe(
    '["kubectl","--request-timeout=30s","create","--filename","-"]\n["kubectl","--request-timeout=30s","--namespace","example-ns","get","lease","example-lease","--output","json"]\n',
  );
});

test('it fails a get of a missing lease with not found and exit 1', async () => {
  const ctx = await setupTest();

  const result = await ctx.runKubectl([
    '--request-timeout=30s',
    '--namespace',
    'example-ns',
    'get',
    'lease',
    'example-lease',
    '--output',
    'json',
  ]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'Error from server (NotFound): leases.coordination.k8s.io "example-lease" not found\n',
  });
});

test('it fails a get with forbidden and exit 1 for an account the forbidden file names', async () => {
  const ctx = await setupTest();

  await mkdir(ctx.store);

  await writeFile(
    join(ctx.store, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await ctx.runKubectl([
    '--request-timeout=30s',
    '--namespace',
    'example-ns',
    'get',
    'lease',
    'example-lease',
    '--output',
    'json',
  ]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "example-lease" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "example-ns"\n',
  });
});

test('it fails a create of an existing lease with already exists and exit 1', async () => {
  const ctx = await setupTest();

  await ctx.runKubectl(
    ['--request-timeout=30s', 'create', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{}}',
  );

  const result = await ctx.runKubectl(
    ['--request-timeout=30s', 'create', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{}}',
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (AlreadyExists): error when creating "STDIN": leases.coordination.k8s.io "example-lease" already exists\n',
  });
});

test('it replaces a lease at its resource version and moves the version on', async () => {
  const ctx = await setupTest();

  await ctx.runKubectl(
    ['--request-timeout=30s', 'create', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{"holderIdentity":"example-holder"}}',
  );

  const result = await ctx.runKubectl(
    ['--request-timeout=30s', 'replace', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease","resourceVersion":"1"},"spec":{}}',
  );

  const lease = await ctx.readLease();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'lease.coordination.k8s.io/example-lease replaced\n',
    stderr: '',
  });

  expect(lease).toStrictEqual({
    metadata: { namespace: 'example-ns', name: 'example-lease', resourceVersion: '2' },
    spec: {},
  });
});

test('it fails a replace at a stale resource version with conflict and exit 1', async () => {
  const ctx = await setupTest();

  await ctx.runKubectl(
    ['--request-timeout=30s', 'create', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{"holderIdentity":"example-holder"}}',
  );

  const result = await ctx.runKubectl(
    ['--request-timeout=30s', 'replace', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease","resourceVersion":"7"},"spec":{}}',
  );

  const lease = await ctx.readLease();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Conflict): error when replacing "STDIN": Operation cannot be fulfilled on leases.coordination.k8s.io "example-lease": the object has been modified; please apply your changes to the latest version and try again\n',
  });

  expect(lease).toStrictEqual({
    metadata: { namespace: 'example-ns', name: 'example-lease', resourceVersion: '1' },
    spec: { holderIdentity: 'example-holder' },
  });
});

test('it fails a replace of a missing lease with not found and exit 1', async () => {
  const ctx = await setupTest();

  const result = await ctx.runKubectl(
    ['--request-timeout=30s', 'replace', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{}}',
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (NotFound): error when replacing "STDIN": leases.coordination.k8s.io "example-lease" not found\n',
  });
});

test('it stores the race file before the next replace so that replace meets a conflict', async () => {
  const ctx = await setupTest();

  await ctx.runKubectl(
    ['--request-timeout=30s', 'create', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{"holderIdentity":"example-holder"}}',
  );

  await writeFile(
    join(ctx.store, 'race.json'),
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{"holderIdentity":"example-racer"}}',
  );

  const result = await ctx.runKubectl(
    ['--request-timeout=30s', 'replace', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease","resourceVersion":"1"},"spec":{}}',
  );

  const lease = await ctx.readLease();
  const stored = await readdir(ctx.store);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Conflict): error when replacing "STDIN": Operation cannot be fulfilled on leases.coordination.k8s.io "example-lease": the object has been modified; please apply your changes to the latest version and try again\n',
  });

  expect(lease).toStrictEqual({
    metadata: { namespace: 'example-ns', name: 'example-lease', resourceVersion: '2' },
    spec: { holderIdentity: 'example-racer' },
  });

  expect(stored.toSorted()).toStrictEqual(['.lock', 'example-ns']);
});

test('it fails closed with exit 97 on any other call', async () => {
  const ctx = await setupTest();

  const result = await ctx.runKubectl([
    '--request-timeout=30s',
    'delete',
    'lease',
    'example-lease',
  ]);

  const calls = await ctx.readCalls();

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: --request-timeout=… delete lease example-lease\n',
  });

  expect(calls).toBe('["kubectl","--request-timeout=30s","delete","lease","example-lease"]\n');
});

test('it fails closed with exit 97 on a call without a request timeout', async () => {
  const ctx = await setupTest();

  const result = await ctx.runKubectl(
    ['create', '--filename', '-'],
    '{"metadata":{"namespace":"example-ns","name":"example-lease"},"spec":{}}',
  );

  const stored = await readdir(ctx.store);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: create --filename -\n',
  });

  expect(stored).toStrictEqual(['.lock']);
});
