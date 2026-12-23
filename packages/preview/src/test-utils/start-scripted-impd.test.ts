import { expect, test } from 'bun:test';
import { startScriptedImpd } from './start-scripted-impd.ts';

test("it answers a procedure's calls in order, then as impd answers a name it doesn't know", async () => {
  const impd = startScriptedImpd({
    'imps/get': [Response.json({ json: 'first' }), Response.json({ json: 'second' })],
  });

  const answers: { status: number; body: string }[] = [];

  for (const name of ['box-a', 'box-b', 'box-c']) {
    const response = await fetch(`${impd.url}/rpc/imps/get`, {
      method: 'POST',
      headers: { authorization: 'Bearer stub-token' },
      body: JSON.stringify({ json: { name } }),
    });

    answers.push({ status: response.status, body: await response.text() });
  }

  expect(answers).toStrictEqual([
    { status: 200, body: '{"json":"first"}' },
    { status: 200, body: '{"json":"second"}' },
    { status: 404, body: 'not found' },
  ]);

  expect(impd.calls).toStrictEqual([
    {
      procedure: 'imps/get',
      body: { json: { name: 'box-a' } },
      authorization: 'Bearer stub-token',
    },
    {
      procedure: 'imps/get',
      body: { json: { name: 'box-b' } },
      authorization: 'Bearer stub-token',
    },
    {
      procedure: 'imps/get',
      body: { json: { name: 'box-c' } },
      authorization: 'Bearer stub-token',
    },
  ]);
});
