import { expect, test } from 'bun:test';
import { parseReleaseVersion } from './parse-release-version.ts';

test('it parses each part as a number', () => {
  expect(parseReleaseVersion('4.10.0')).toStrictEqual({
    major: 4,
    minor: 10,
    patch: 0,
    prerelease: undefined,
  });
});

test.each([
  ['4.10.0-rc.1', { major: 4, minor: 10, patch: 0, prerelease: 'rc.1' }],
  ['9.0.0-rc', { major: 9, minor: 0, patch: 0, prerelease: 'rc' }],
  ['1.2.3-alpha-2.0.x', { major: 1, minor: 2, patch: 3, prerelease: 'alpha-2.0.x' }],
  ['1.2.3-01a', { major: 1, minor: 2, patch: 3, prerelease: '01a' }],
])('it parses the prerelease %p', (text, version) => {
  expect(parseReleaseVersion(text)).toStrictEqual(version);
});

test.each([
  'v4.10.0',
  '4.10',
  '4.10.0-',
  '4.10.0-rc..1',
  '4.10.0-rc.01',
  '4.10.0-rc.1+build',
  '4.10.0 ',
  'x.y.z',
  '',
])('it gives no version for %p', (text) => {
  expect(parseReleaseVersion(text)).toBeUndefined();
});
