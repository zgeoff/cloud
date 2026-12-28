import { expect, test } from 'bun:test';
import { createImpClient } from '@impz/client';
import { buildImpdListHandler } from './build-impd-list-handler.ts';
import { network } from './network.ts';

test('it answers an impd client with no imp, and hands on the authorization header', async () => {
  const authorizations: (string | null)[] = [];

  network.use(buildImpdListHandler((authorization) => authorizations.push(authorization)));

  const client = createImpClient({ url: 'https://impd.example.test', token: 'impd-token-9999' });

  const imps = await client.imps.list();

  expect({ imps, authorizations }).toStrictEqual({
    imps: [],
    authorizations: ['Bearer impd-token-9999'],
  });
});
