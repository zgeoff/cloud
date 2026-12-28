import { expect, onTestFinished, test } from 'bun:test';
import { startTestImpd } from '@impz/testing';
import { buildImpdListHandler } from './build-impd-list-handler.ts';
import { network } from './network.ts';

// starting a real impd takes several seconds on a small host, past bun's 5 s limit
test("it answers impd's imp list as a real impd with no imp does, and hands on the authorization header", async () => {
  const impd = await startTestImpd();

  onTestFinished(impd.stop);

  const minted = await impd.client.tokens.create({ name: 'orchard', scope: 'manage' });

  const authorizations: (string | null)[] = [];

  network.use(
    buildImpdListHandler((authorization) => {
      authorizations.push(authorization);
    }),
  );

  // the real impd serves loopback, which the test network lets through
  const answers = await Promise.all(
    [impd.url, 'https://impd.example.test'].map(async (origin) => {
      const response = await fetch(`${origin}/rpc/imps/list`, {
        method: 'POST',
        headers: { authorization: `Bearer ${minted.secret}` },
      });

      const body: unknown = await response.json();

      return { status: response.status, body };
    }),
  );

  expect({ answers, authorizations }).toStrictEqual({
    answers: [
      { status: 200, body: { json: [] } },
      { status: 200, body: { json: [] } },
    ],
    authorizations: [`Bearer ${minted.secret}`],
  });
}, 60_000);
