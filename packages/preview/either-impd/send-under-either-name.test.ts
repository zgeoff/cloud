import { expect, test } from 'bun:test';
import { startScriptedImpd } from '../src/test-utils/start-scripted-impd.ts';
import { sendUnderEitherName } from './send-under-either-name.ts';

test('it answers that the procedure is unknown when impd knows neither name', async () => {
  const impd = startScriptedImpd({});

  const answer = await sendUnderEitherName(
    new Request(`${impd.url}/rpc/grants/details`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'pv-0a1b2c3d-7' } }),
    }),
  );

  const body = await answer.text();

  expect({ status: answer.status, body }).toStrictEqual({ status: 404, body: 'not found' });
  expect(impd.calls.map((call) => call.procedure)).toStrictEqual(['grants/details', 'grants/list']);
});
