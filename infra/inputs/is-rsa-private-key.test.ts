import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { isRSAPrivateKey } from './is-rsa-private-key.ts';

test('it accepts an RSA private key in PEM form', () => {
  const key = generateKeyPairSync('rsa', {
    modulusLength: 1024,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;

  expect(isRSAPrivateKey(key)).toBeTrue();
});

test('it refuses a private key of another type', () => {
  const key = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;

  expect(isRSAPrivateKey(key)).toBeFalse();
});

test('it refuses text that is no key', () => {
  expect(isRSAPrivateKey('not-a-key')).toBeFalse();
});
