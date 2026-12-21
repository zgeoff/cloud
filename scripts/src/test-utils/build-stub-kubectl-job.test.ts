import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStubKubectlJob } from './build-stub-kubectl-job.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it refuses a ConfigMap create while one of that name exists, as kubectl does', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    configMaps: ['nixie-sandbox-images'],
  });

  const runner = buildStubRunner(kubectl.handler);

  const result = await runner.run(['kubectl', 'create', '--filename', '-'], {
    stdin: Buffer.from(
      JSON.stringify({ kind: 'ConfigMap', metadata: { name: 'nixie-sandbox-images' } }),
    ),
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 1,
    stderr:
      'Error from server (AlreadyExists): error when creating "STDIN": configmaps "nixie-sandbox-images" already exists\n',
  });
});

test('it refuses only the ConfigMap deletes it was told to refuse, as Forbidden, and keeps the ConfigMap', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    configMaps: ['nixie-sandbox-images'],
    refusedDeletes: [0],
  });

  const runner = buildStubRunner(kubectl.handler);
  const remove = ['kubectl', 'delete', 'configmap', 'nixie-sandbox-images', '--ignore-not-found'];

  const refused = await runner.run(remove);

  const keptAfterRefusal = [...kubectl.configMaps];

  const removed = await runner.run(remove);

  expect({ exitCode: refused.exitCode, stderr: refused.stderr.toString() }).toStrictEqual({
    exitCode: 1,
    stderr:
      'Error from server (Forbidden): configmaps "nixie-sandbox-images" is forbidden: User "deploy" cannot delete resource "configmaps" in API group "" in the namespace "nixie"\n',
  });

  expect(keptAfterRefusal).toStrictEqual(['nixie-sandbox-images']);
  expect(removed.stdout.toString()).toBe('configmap "nixie-sandbox-images" deleted\n');
  expect(kubectl.configMaps).toBeEmpty();
});

test('it names a created Job by the name its generateName gives', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
  });

  const runner = buildStubRunner(kubectl.handler);

  const result = await runner.run(['kubectl', 'create', '--filename', '-', '--output', 'name'], {
    stdin: Buffer.from(
      JSON.stringify({ kind: 'Job', metadata: { generateName: 'nixie-sandbox-images-' } }),
    ),
  });

  expect(result.stdout.toString()).toBe('job.batch/nixie-sandbox-images-x7k2p\n');

  expect(kubectl.createdObjects).toStrictEqual([
    { kind: 'Job', metadata: { generateName: 'nixie-sandbox-images-' } },
  ]);
});

test('it refuses the Job create with the error it was given, and still records the Job', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    jobRefusal:
      'Error from server (Forbidden): error when creating "STDIN": jobs.batch is forbidden: exceeded quota: nixie-jobs\n',
  });

  const runner = buildStubRunner(kubectl.handler);

  const result = await runner.run(['kubectl', 'create', '--filename', '-', '--output', 'name'], {
    stdin: Buffer.from(JSON.stringify({ kind: 'Job' })),
  });

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Forbidden): error when creating "STDIN": jobs.batch is forbidden: exceeded quota: nixie-jobs\n',
  });

  expect(kubectl.createdObjects).toStrictEqual([{ kind: 'Job' }]);
});

test("it answers each get with the next of the Job's conditions and keeps the last", async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[], [{ type: 'Complete', status: 'True' }]],
    logs: '',
  });

  const runner = buildStubRunner(kubectl.handler);
  const get = ['kubectl', 'get', '--output', 'json', 'job.batch/nixie-sandbox-images-x7k2p'];
  const answers = [await runner.run(get), await runner.run(get), await runner.run(get)];

  expect(answers.map((answer) => answer.stdout.toString())).toStrictEqual([
    '{"kind":"Job","status":{"conditions":[],"ready":0}}',
    '{"kind":"Job","status":{"conditions":[{"type":"Complete","status":"True"}],"ready":0}}',
    '{"kind":"Job","status":{"conditions":[{"type":"Complete","status":"True"}],"ready":0}}',
  ]);
});

test('it times out only the Job reads it was told to refuse, and answers the next with the first conditions', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[{ type: 'Complete', status: 'True' }]],
    logs: '',
    refusedGets: [0],
  });

  const runner = buildStubRunner(kubectl.handler);
  const get = ['kubectl', 'get', '--output', 'json', 'job.batch/nixie-sandbox-images-x7k2p'];

  const refused = await runner.run(get);
  const answered = await runner.run(get);

  expect({ exitCode: refused.exitCode, stderr: refused.stderr.toString() }).toStrictEqual({
    exitCode: 1,
    stderr:
      'Error from server (InternalError): an error on the server ("etcdserver: request timed out") has prevented the request from succeeding (get jobs.batch nixie-sandbox-images-x7k2p)\n',
  });

  expect(answered.stdout.toString()).toBe(
    '{"kind":"Job","status":{"conditions":[{"type":"Complete","status":"True"}],"ready":0}}',
  );
});

test('it reports the pod ready from the get it was told', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    readyFromGet: 1,
  });

  const runner = buildStubRunner(kubectl.handler);
  const get = ['kubectl', 'get', '--output', 'json', 'job.batch/nixie-sandbox-images-x7k2p'];
  const answers = [await runner.run(get), await runner.run(get), await runner.run(get)];

  expect(answers.map((answer) => answer.stdout.toString())).toStrictEqual([
    '{"kind":"Job","status":{"conditions":[],"ready":0}}',
    '{"kind":"Job","status":{"conditions":[],"ready":1}}',
    '{"kind":"Job","status":{"conditions":[],"ready":1}}',
  ]);
});

test('it streams the followed log', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    followedLog: { stdout: 'held nixie-fetch-77aa88bb99cc\n' },
  });

  const runner = buildStubRunner(kubectl.handler);

  const followed = await runner.run([
    'kubectl',
    'logs',
    '--follow',
    'job.batch/nixie-sandbox-images-x7k2p',
  ]);

  expect({
    exitCode: followed.exitCode,
    stdout: followed.stdout.toString(),
    stderr: followed.stderr.toString(),
  }).toStrictEqual({ exitCode: 0, stdout: 'held nixie-fetch-77aa88bb99cc\n', stderr: '' });
});

test("it refuses the pod's log once the pod is gone", async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: 'held nixie-fetch-77aa88bb99cc\n',
    isPodGone: true,
  });

  const runner = buildStubRunner(kubectl.handler);

  const plain = await runner.run(['kubectl', 'logs', 'job.batch/nixie-sandbox-images-x7k2p']);

  expect({
    exitCode: plain.exitCode,
    stdout: plain.stdout.toString(),
    stderr: plain.stderr.toString(),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'error: timed out waiting for the condition\n',
  });
});

test("it reports the Job's deadline in each get when it was given one", async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    deadlineSeconds: 900,
  });

  const runner = buildStubRunner(kubectl.handler);

  const answer = await runner.run([
    'kubectl',
    'get',
    '--output',
    'json',
    'job.batch/nixie-sandbox-images-x7k2p',
  ]);

  expect(answer.stdout.toString()).toBe(
    '{"kind":"Job","spec":{"activeDeadlineSeconds":900},"status":{"conditions":[],"ready":0}}',
  );
});

test('it ends the followed log on the error it was given, after the lines it streamed', async () => {
  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: '',
    followedLog: {
      stdout: 'held nixie-fetch-77aa88bb99cc\n',
      breakError: 'error: http2: client connection lost\n',
    },
  });

  const runner = buildStubRunner(kubectl.handler);

  const followed = await runner.run([
    'kubectl',
    'logs',
    '--follow',
    'job.batch/nixie-sandbox-images-x7k2p',
  ]);

  expect({
    exitCode: followed.exitCode,
    stdout: followed.stdout.toString(),
    stderr: followed.stderr.toString(),
  }).toStrictEqual({
    exitCode: 1,
    stdout: 'held nixie-fetch-77aa88bb99cc\n',
    stderr: 'error: http2: client connection lost\n',
  });
});

test('it records the text and the mode of the file that KUBECONFIG names', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stub-kubectl-job-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  await writeFile(join(directory, 'kubeconfig'), 'apiVersion: v1\n', { mode: 0o600 });

  const kubectl = buildStubKubectlJob({
    jobName: 'nixie-sandbox-images-x7k2p',
    conditions: [[]],
    logs: 'added nixie-fetch-77aa88bb99cc\n',
  });

  const runner = buildStubRunner(kubectl.handler);

  const result = await runner.run(['kubectl', 'logs', 'job.batch/nixie-sandbox-images-x7k2p'], {
    env: { KUBECONFIG: join(directory, 'kubeconfig') },
  });

  expect(result.stdout.toString()).toBe('added nixie-fetch-77aa88bb99cc\n');
  expect(kubectl.kubeconfigs).toStrictEqual([{ text: 'apiVersion: v1\n', mode: 0o600 }]);
});
