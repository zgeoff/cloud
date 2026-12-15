import { expect, test } from 'bun:test';
import { findRemoteRef } from './find-remote-ref.ts';

function setupTest() {
  return new Map([
    ['refs/heads/main', 'a'.repeat(40)],
    ['refs/heads/v1', 'b'.repeat(40)],
    ['refs/tags/v1', 'c'.repeat(40)],
    ['refs/tags/v2', 'd'.repeat(40)],
    ['refs/tags/v2^{}', 'e'.repeat(40)],
  ]);
}

test.each([
  ['main', { sha: 'a'.repeat(40), branch: 'main' }],
  ['refs/heads/main', { sha: 'a'.repeat(40), branch: 'main' }],
  ['v1', { sha: 'b'.repeat(40), branch: 'v1' }],
  ['refs/tags/v1', { sha: 'c'.repeat(40), branch: null }],
  ['v2', { sha: 'e'.repeat(40), branch: null }],
  ['refs/heads/v2', null],
  ['refs/tags/main', null],
  ['missing', null],
])('#findRemoteRef resolves %s', (ref, expected) => {
  expect(findRemoteRef(setupTest(), ref)).toStrictEqual(expected);
});
