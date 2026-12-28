import { createPrivateKey } from 'node:crypto';

// GitHub takes only an RS256 JWT, so an App's key of any other type can't sign it
export function isRSAPrivateKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === 'rsa';
  } catch {
    return false;
  }
}
