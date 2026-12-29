import { expect, test } from 'bun:test';
import { requireHomeUbuntuRef } from './require-home-ubuntu-ref.ts';

test('it keeps the existing tag for the approved home image', () => {
  expect(
    requireHomeUbuntuRef('sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a'),
  ).toBe('mirror.gcr.io/library/ubuntu:24.04');
});

test('it refuses new bytes under the same tag', () => {
  expect(() => requireHomeUbuntuRef(`sha256:${'a'.repeat(64)}`)).toThrowWithMessage(
    Error,
    'Review the ubuntu digest on geoffcloud-home before applying',
  );
});
