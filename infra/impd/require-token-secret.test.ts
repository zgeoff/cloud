import { expect, test } from 'bun:test';
import { requireTokenSecret } from './require-token-secret.ts';

test("it returns the new token's secret", () => {
  expect(requireTokenSecret('imp_quarry-test-value', 'boxxy-reviews')).toBe(
    'imp_quarry-test-value',
  );
});

test.each([
  ['empty', ''],
  ['missing', undefined],
])('it refuses an %s secret, and names the token', (_, value) => {
  expect(() => requireTokenSecret(value, 'boxxy-reviews')).toThrow(
    'impd must return a secret for the new token boxxy-reviews',
  );
});
