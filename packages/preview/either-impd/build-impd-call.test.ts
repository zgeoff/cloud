import { expect, test } from 'bun:test';
import { buildImpdCall } from './build-impd-call.ts';

test("it builds a call to another procedure with the caller's token", async () => {
  const caller = new Request('http://127.0.0.1:1/rpc/imps/create', {
    method: 'POST',
    headers: { authorization: 'Bearer stub-token', 'content-type': 'application/json' },
    body: JSON.stringify({ json: { name: 'pv-0a1b2c3d-7' } }),
  });

  const call = buildImpdCall(caller, 'operations/wait', { id: 'op-1' });

  const body = await call.json();

  expect({
    url: call.url,
    method: call.method,
    headers: Object.fromEntries(call.headers),
    redirect: call.redirect,
    body,
  }).toStrictEqual({
    url: 'http://127.0.0.1:1/rpc/operations/wait',
    method: 'POST',
    headers: { authorization: 'Bearer stub-token', 'content-type': 'application/json' },
    redirect: 'manual',
    body: { json: { id: 'op-1' } },
  });
});
