import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { requireBoxxyImpd } from './require-boxxy-impd.ts';

test("it returns boxxy's impd token", () => {
  const impd = { token: output('imp_orchard-test-value') };

  expect(requireBoxxyImpd(impd)).toBe(impd);
});

test('it refuses boxxy while impd makes it no token, and says what to set', () => {
  expect(() => requireBoxxyImpd(undefined)).toThrow(
    'stack config "impd" must be true while boxxy deploys',
  );
});
