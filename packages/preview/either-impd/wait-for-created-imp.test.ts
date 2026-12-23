import { expect, test } from 'bun:test';
import { startScriptedImpd } from '../src/test-utils/start-scripted-impd.ts';
import { waitForCreatedImp } from './wait-for-created-imp.ts';

test('it reads the imp of an operation that has already succeeded without a wait', async () => {
  const imp = { json: { id: 'imp-1', name: 'pv-0a1b2c3d-7', state: 'running' } };
  const impd = startScriptedImpd({ 'imps/get': [Response.json(imp)] });

  const answer = await waitForCreatedImp(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      headers: { authorization: 'Bearer stub-token' },
    }),
    { id: 'op-1', kind: 'imp.create', impId: 'imp-1', state: 'succeeded', error: null },
  );

  await expect(answer.json()).resolves.toStrictEqual(imp);

  expect(impd.calls).toStrictEqual([
    {
      procedure: 'imps/get',
      body: { json: { name: 'imp-1' } },
      authorization: 'Bearer stub-token',
    },
  ]);
});
