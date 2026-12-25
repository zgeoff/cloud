import { expect, test } from 'bun:test';
import { requireStickybeakMachineImage } from './require-stickybeak-machine-image.ts';

test('it fails naming stack config impd while impd is off', () => {
  expect(() => requireStickybeakMachineImage(undefined)).toThrow(
    'stack config "impd" must be true while stickybeak deploys',
  );
});
