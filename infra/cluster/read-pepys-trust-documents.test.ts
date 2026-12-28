import { expect, test } from 'bun:test';
import { readPepysTrustDocuments } from './read-pepys-trust-documents.ts';

test('it gives the ConfigMap each trust document in deploy/pepys/forwarder-issuers, byte for byte', async () => {
  const document = await Bun.file(
    new URL('../../deploy/pepys/forwarder-issuers/home-wsl.json', import.meta.url),
  ).text();

  expect(readPepysTrustDocuments('forwarder-issuers')).toStrictEqual({ 'home-wsl.json': document });
});

test("it gives the ConfigMap the home server's trust document in deploy/pepys/imp-issuers, byte for byte", async () => {
  const document = await Bun.file(
    new URL('../../deploy/pepys/imp-issuers/geoffcloud-home.json', import.meta.url),
  ).text();

  expect(readPepysTrustDocuments('imp-issuers')).toStrictEqual({
    'geoffcloud-home.json': document,
  });
});
