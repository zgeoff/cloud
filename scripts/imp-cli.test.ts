import { expect, test } from 'bun:test';
import {
  buildHostImpArgv,
  buildImpArgv,
  formatImpCommand,
  loadHostImpJSON,
  loadImpJSON,
} from './imp-cli.ts';
import { buildMockCredentialsHostScenario } from './src/test-utils/build-mock-credentials-host-scenario.ts';
import { buildStubCredentialsHost } from './src/test-utils/build-stub-credentials-host.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

test('#buildImpArgv puts imp’s CLI before the arguments', () => {
  expect(buildImpArgv(['images', 'remove', 'agent-abc1234'])).toStrictEqual([
    'impz',
    'images',
    'remove',
    'agent-abc1234',
  ]);
});

test('#buildHostImpArgv runs the CLI in imp-host without -i when the call reads no stdin', () => {
  expect(buildHostImpArgv(['tokens', 'list'])).toStrictEqual([
    'podman',
    'exec',
    'imp-host',
    'impz',
    'tokens',
    'list',
  ]);
});

test('#buildHostImpArgv passes podman -i when the call reads stdin', () => {
  expect(buildHostImpArgv(['secrets', 'add', 'glm'], { stdin: true })).toStrictEqual([
    'podman',
    'exec',
    '-i',
    'imp-host',
    'impz',
    'secrets',
    'add',
    'glm',
  ]);
});

test('#buildHostImpArgv passes each env name to podman without a value, so podman copies its own', () => {
  expect(buildHostImpArgv(['tokens', 'whoami'], { env: ['IMP_TOKEN', 'IMP_URL'] })).toStrictEqual([
    'podman',
    'exec',
    '-e',
    'IMP_TOKEN',
    '-e',
    'IMP_URL',
    'imp-host',
    'impz',
    'tokens',
    'whoami',
  ]);
});

test('#formatImpCommand writes the call as a person types it', () => {
  expect(formatImpCommand(['tokens', 'remove', 'atc-cloud'])).toBe('impz tokens remove atc-cloud');
});

test('#loadImpJSON parses the answer of the call it runs', async () => {
  const stub = buildStubRunner(() => ({ stdout: '[{"name":"agent-check-abc1234"}]\n' }));

  const list = await loadImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {} }, [
    'list',
  ]);

  expect(list).toStrictEqual([{ name: 'agent-check-abc1234' }]);
  expect(stub.calls.map((call) => call.argv)).toStrictEqual([['impz', 'list']]);
});

test('#loadImpJSON stops when imp prints no JSON, naming the call', async () => {
  const stub = buildStubRunner(() => ({ stdout: 'NAME  IMAGE\n' }));

  await expect(
    loadImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {} }, ['images', 'list']),
  ).rejects.toMatchObject({ exitCode: 1, message: 'no JSON from impz images list' });
});

test('#loadImpJSON stops with imp’s exit code when the call fails', async () => {
  const stub = buildStubRunner(() => ({
    exitCode: 1,
    stderr:
      '{"error":{"kind":"refused","code":"UNAUTHORIZED","message":"unauthorized: set IMP_TOKEN"}}\n',
  }));

  await expect(
    loadImpJSON({ run: stub.run, printOut: () => {}, printErr: () => {} }, ['list']),
  ).rejects.toMatchObject({ exitCode: 1 });
});

test('#loadHostImpJSON reads impd’s tokens through the CLI in imp-host over ssh as root', async () => {
  const host = buildMockCredentialsHostScenario();
  const stub = buildStubRunner(buildStubCredentialsHost(host).answer);

  const tokens = await loadHostImpJSON(
    { run: stub.run, printOut: () => {}, printErr: () => {}, host: '100.69.47.33' },
    ['tokens', 'list'],
  );

  expect(tokens).toStrictEqual(host.tokens);

  expect(stub.calls).toStrictEqual([
    {
      argv: [
        'ssh',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=15',
        'root@100.69.47.33',
        "'podman' 'exec' 'imp-host' 'impz' 'tokens' 'list'",
      ],
      stdin: '',
      options: { timeoutMs: 120_000 },
    },
  ]);
});

test('#loadHostImpJSON stops with podman’s exit code when imp-host is stopped', async () => {
  const stub = buildStubRunner(
    buildStubCredentialsHost(buildMockCredentialsHostScenario({ stoppedAt: 'secret-ls' })).answer,
  );

  await expect(
    loadHostImpJSON(
      { run: stub.run, printOut: () => {}, printErr: () => {}, host: '100.69.47.33' },
      ['secrets', 'list'],
    ),
  ).rejects.toMatchObject({ exitCode: 125 });
});

test('#loadHostImpJSON stops when imp prints something other than JSON, naming the call', async () => {
  const stub = buildStubRunner(() => ({ stdout: 'imp: unknown command\n' }));

  await expect(
    loadHostImpJSON(
      { run: stub.run, printOut: () => {}, printErr: () => {}, host: '100.69.47.33' },
      ['secrets', 'list'],
    ),
  ).rejects.toMatchObject({ exitCode: 1, message: 'no JSON from impz secrets list' });
});

test('#loadHostImpJSON sends its stdin to the CLI through podman exec -i', async () => {
  const host = buildStubCredentialsHost(buildMockCredentialsHostScenario({ secrets: [] }));
  const stub = buildStubRunner(host.answer);

  await loadHostImpJSON(
    { run: stub.run, printOut: () => {}, printErr: () => {}, host: '100.69.47.33' },
    [
      'secrets',
      'add',
      'glm',
      '--kind',
      'custom',
      '--hosts',
      'api.z.ai',
      '--header',
      'authorization',
      '--scheme',
      'bearer',
    ],
    Buffer.from('zai_fixture_key\n'),
  );

  expect(host.secretValues).toStrictEqual({ glm: 'zai_fixture_key' });

  expect(stub.calls).toStrictEqual([
    {
      argv: [
        'ssh',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=15',
        'root@100.69.47.33',
        "'podman' 'exec' '-i' 'imp-host' 'impz' 'secrets' 'add' 'glm' '--kind' 'custom' '--hosts' 'api.z.ai' '--header' 'authorization' '--scheme' 'bearer'",
      ],
      stdin: 'zai_fixture_key\n',
      options: { timeoutMs: 120_000 },
    },
  ]);
});
