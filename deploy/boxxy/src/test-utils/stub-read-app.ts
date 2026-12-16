import { generateKeyPairSync } from 'node:crypto';

// GitHub makes an App's key as 2048-bit RSA and hands it out as PKCS#1 PEM
// (docs.github.com/en/apps: managing-private-keys-for-github-apps); GitHub keeps the public half
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });

// the stand-in read App and its one installation
export const stubReadApp = {
  clientID: 'Iv23liStubReadApp',
  installationID: '91234567',
  privateKeyPEM: keyPair.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
  publicKey: keyPair.publicKey,
};
