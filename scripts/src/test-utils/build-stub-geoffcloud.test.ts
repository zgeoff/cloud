import { expect, test } from 'bun:test';
import { buildTCPProbe } from '../../build-tcp-probe.ts';
import { toShellArg } from '../../to-shell-arg.ts';
import { buildStubGeoffcloud } from './build-stub-geoffcloud.ts';

test('it prints impd’s address once for each socket type, address first, as getent ahosts does', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const result = await host.runRemote('getent ahosts dash.impz.geoff.cloud');

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '100.88.1.2 STREAM dash.impz.geoff.cloud\n100.88.1.2 DGRAM',
    stderr: '',
  });
});

test('it connects the host’s probe only to an address the scenario lets the host reach', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const reached = await host.runRemote(buildTCPProbe({ host: '10.42.0.17', port: 8080 }));
  const dropped = await host.runRemote(buildTCPProbe({ host: '10.43.12.9', port: 8080 }));

  expect(reached.stdout).toBe('probe-exit:0\n');
  expect(dropped.stdout).toBe('probe-exit:124\n');
});

test('it answers a sandbox’s probe from the sandbox’s reach once impz create has created it', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const created = await host.runRemote(
    'podman exec imp-host impz create fetch-check-1a2b3c4d --image nixie-fetch-9c4e2a71b0d3 --policy public --memory 192',
  );

  const probe = await host.runRemote(
    `podman exec imp-host impz exec fetch-check-1a2b3c4d -- bash -c ${toShellArg(buildTCPProbe({ host: '1.1.1.1', port: 443 }))}`,
  );

  expect(created).toStrictEqual({
    exitCode: 0,
    stdout: '{"name":"fetch-check-1a2b3c4d","state":"running"}\n',
    stderr: '',
  });

  expect(probe).toStrictEqual({ exitCode: 0, stdout: 'probe-exit:0\n', stderr: '' });
  expect(host.sandboxes).toStrictEqual(new Set(['fetch-check-1a2b3c4d']));
});

test('it refuses impz remove on a sandbox that does not exist, as impz does', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const removed = await host.runRemote('podman exec imp-host impz remove fetch-check-1a2b3c4d');

  expect(removed).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '{"error":{"kind":"refused","code":"NOT_FOUND","message":"imp fetch-check-1a2b3c4d not found","data":{"kind":"imp","name":"fetch-check-1a2b3c4d"}}}\n',
  });
});

test('it ends impz exec on a sandbox that does not exist with exit 255 and a line of text', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const result = await host.runRemote(
    'podman exec imp-host impz exec fetch-check-1a2b3c4d -- true',
  );

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'impz: NOT_FOUND: imp fetch-check-1a2b3c4d not found\n',
  });
});

test('it refuses a sandbox that is not public on a nixie fetch image', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const created = await host.runRemote(
    'podman exec imp-host impz create fetch-check-1a2b3c4d --image nixie-fetch-9c4e2a71b0d3',
  );

  expect(created).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr:
      'unexpected: podman exec imp-host impz create fetch-check-1a2b3c4d --image nixie-fetch-9c4e2a71b0d3',
  });

  expect(host.sandboxes).toBeEmpty();
});

test('it answers a command it does not model with exit 97', async () => {
  const host = buildStubGeoffcloud({
    manifest:
      '{"fetch":"ghcr.io/zgeoff/nixie-fetch:0.3.0@sha256:9c4e2a71b0d35f68e1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708"}',
    impdAddresses: ['100.88.1.2'],
    nodeAddresses: ['104.250.100.18', '2401:a4a0:4:17f::1'],
    podAddress: '10.42.0.17',
    serviceAddress: '10.43.12.9',
    hostReaches: ['10.42.0.17:8080'],
    sandboxReaches: ['1.1.1.1:443'],
    page: '200 true\n',
    createExitCode: 0,
  });

  const result = await host.runRemote('rm -rf /var/lib/rancher');

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: rm -rf /var/lib/rancher',
  });
});
