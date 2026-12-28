import { expect, test } from 'bun:test';
import { requireStickybeakImpd } from './require-stickybeak-impd.ts';

test('it fails naming stack config impd while impd is off', () => {
  expect(() => requireStickybeakImpd(undefined)).toThrow(
    'stack config "impd" must be true while stickybeak deploys',
  );
});
