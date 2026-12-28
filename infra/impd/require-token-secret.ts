import invariant from 'tiny-invariant';

// impd returns a token's secret only when it creates the token, so an empty one would leave the
// token's holder with nothing to send
export function requireTokenSecret(value: string | undefined, name: string): string {
  invariant(
    value !== undefined && value !== '',
    `impd must return a secret for the new token ${name}`,
  );

  return value;
}
