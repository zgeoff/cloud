import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import {
  checkPepysForwarderTrust,
  requirePepysForwarderTrust,
} from './check-pepys-forwarder-trust.ts';

test("it fails when impd's document holds a key that a forwarder's document holds", () => {
  const key = {
    kty: 'EC',
    crv: 'P-256',
    x: 'GTYDWbDqusa_95TjCkuzS-aL_iBGJnEFRH2MBAbKFJ8',
    y: 'Rg0TemO3yFIBkShwuricjUqcf7im7HAlBY4yGnz8rfQ',
    kid: 'orchard-key',
    alg: 'ES256',
    use: 'sig',
  };

  const forwarders = {
    'orchard-pc.json': JSON.stringify({
      issuer: 'orchard-pc',
      keys: [{ ...key, kid: 'other' }],
      retire: [],
    }),
  };

  expect(() =>
    requirePepysForwarderTrust(
      forwarders,
      {},
      JSON.stringify({ issuer: 'geoffcloud', keys: [key], retire: [] }),
    ),
  ).toThrow(
    "deploy/pepys/forwarder-issuers/orchard-pc.json holds a key that an imp host's trust document holds",
  );
});

test("it returns the forwarders' documents through impd's output when no key repeats", async () => {
  const forwarders = {
    'orchard-pc.json': JSON.stringify({
      issuer: 'orchard-pc',
      keys: [
        {
          kty: 'EC',
          crv: 'P-256',
          x: 'b3JjaGFyZC1rZXkteC1mb3J3YXJkZXI',
          y: 'Rg0TemO3yFIBkShwuricjUqcf7im7HAlBY4yGnz8rfQ',
          kid: 'orchard-key',
          alg: 'ES256',
          use: 'sig',
        },
      ],
      retire: [],
    }),
  };

  const impd = JSON.stringify({
    issuer: 'geoffcloud',
    keys: [
      {
        kty: 'EC',
        crv: 'P-256',
        x: 'GTYDWbDqusa_95TjCkuzS-aL_iBGJnEFRH2MBAbKFJ8',
        y: 'Rg0TemO3yFIBkShwuricjUqcf7im7HAlBY4yGnz8rfQ',
        kid: 'geoffcloud-key',
        alg: 'ES256',
        use: 'sig',
      },
    ],
    retire: [],
  });

  const documents = await resolveOutput(checkPepysForwarderTrust(forwarders, {}, output(impd)));

  expect(documents).toStrictEqual(forwarders);
});
