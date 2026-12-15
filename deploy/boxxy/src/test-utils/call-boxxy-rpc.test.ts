import { expect, onTestFinished, test } from 'bun:test';
import { callBoxxyRPC } from './call-boxxy-rpc.ts';

test('it posts the input under json with the bearer token, and answers the status and body', async () => {
  const received: unknown[] = [];

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/rpc/item/list': async (request) => {
        received.push({
          authorization: request.headers.get('authorization'),
          body: await request.json(),
        });

        return Response.json({ json: { items: [] } }, { status: 200 });
      },
    },
  });

  onTestFinished(() => server.stop(true));

  const answer = await callBoxxyRPC(server.url.origin, 'token-a', 'item/list', {});

  expect({ answer, received }).toStrictEqual({
    answer: { status: 200, body: { json: { items: [] } } },
    received: [{ authorization: 'Bearer token-a', body: { json: {} } }],
  });
});

test('it sends each header given beside the bearer token', async () => {
  const received: unknown[] = [];

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/rpc/item/list': (request) => {
        received.push({
          authorization: request.headers.get('authorization'),
          identity: request.headers.get('imp-identity'),
        });

        return Response.json({ json: { items: [] } }, { status: 200 });
      },
    },
  });

  onTestFinished(() => server.stop(true));

  await callBoxxyRPC(server.url.origin, 'token-a', 'item/list', {}, { 'imp-identity': 'jwt-b' });

  expect(received).toStrictEqual([{ authorization: 'Bearer token-a', identity: 'jwt-b' }]);
});
