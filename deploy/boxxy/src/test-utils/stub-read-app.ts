import { generateKeyPairSync } from 'node:crypto';

// the stand-in read App and its one installation; GitHub makes an App's key as 2048-bit RSA and
// hands it out as PKCS#1 PEM (docs.github.com/en/apps: managing-private-keys-for-github-apps)
export const stubReadApp = {
  clientID: 'Iv23liStubReadApp',
  installationID: '91234567',
  privateKeyPEM: generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs1', format: 'pem' })
    .toString(),
};
