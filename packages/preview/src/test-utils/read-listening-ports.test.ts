import { expect, test } from 'bun:test';
import { readListeningPorts } from './read-listening-ports.ts';

test('it lists the port of a listener this process holds open', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = server.port ?? -1;

  const ports = await readListeningPorts();

  await server.stop(true);

  expect(ports).toContain(port);
});

test('it leaves out the port of a listener this process has closed', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = server.port ?? -1;

  await server.stop(true);

  const ports = await readListeningPorts();

  expect(ports).not.toContain(port);
});

test('it leaves out a socket that connects but does not listen', async () => {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => {} } });

  const client = await Bun.connect({
    hostname: '127.0.0.1',
    port: server.port,
    socket: { data: () => {} },
  });

  const ports = await readListeningPorts();

  client.end();
  server.stop(true);

  expect(ports).not.toContain(client.localPort);
});
