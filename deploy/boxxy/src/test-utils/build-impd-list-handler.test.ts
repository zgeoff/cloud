import { expect, test } from 'bun:test';
import { buildImpdListHandler } from './build-impd-list-handler.ts';
import { network } from './network.ts';

test("it answers impd's imp list with no imp, and hands on the authorization header", async () => {
  const authorizations: (string | null)[] = [];

  network.use(
    buildImpdListHandler((authorization) => {
      authorizations.push(authorization);
    }),
  );

  const response = await fetch('https://impd.example.test/rpc/imps/list', {
    method: 'POST',
    headers: { authorization: 'Bearer impd-token-9999' },
  });

  const body: unknown = await response.json();

  expect({ body, authorizations }).toStrictEqual({
    body: { json: [] },
    authorizations: ['Bearer impd-token-9999'],
  });
});
