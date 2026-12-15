import { expect, test } from 'bun:test';
import { readPepysTrustDocuments } from './read-pepys-trust-documents.ts';

test('it gives the ConfigMap each trust document in deploy/pepys/forwarder-issuers, byte for byte', async () => {
  const document = await Bun.file(
    new URL('../../deploy/pepys/forwarder-issuers/home-wsl.json', import.meta.url),
  ).text();

  expect(readPepysTrustDocuments('forwarder-issuers')).toStrictEqual({ 'home-wsl.json': document });
});

test('it gives no document for a folder that holds none', () => {
  expect(readPepysTrustDocuments('imp-issuers')).toStrictEqual({});
});
