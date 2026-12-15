import { expect, test } from 'bun:test';
import { isNewerVersion } from './is-newer-version.ts';

test.each([
  {
    label: 'a later major',
    candidate: { major: 2, minor: 0, patch: 0, prerelease: undefined },
    base: { major: 1, minor: 9, patch: 9, prerelease: undefined },
    newer: true,
  },
  {
    label: 'a later minor',
    candidate: { major: 1, minor: 10, patch: 0, prerelease: undefined },
    base: { major: 1, minor: 9, patch: 9, prerelease: undefined },
    newer: true,
  },
  {
    label: 'a later patch',
    candidate: { major: 1, minor: 9, patch: 10, prerelease: undefined },
    base: { major: 1, minor: 9, patch: 9, prerelease: undefined },
    newer: true,
  },
  {
    label: 'the same version',
    candidate: { major: 1, minor: 9, patch: 9, prerelease: undefined },
    base: { major: 1, minor: 9, patch: 9, prerelease: undefined },
    newer: false,
  },
  {
    label: 'an earlier minor',
    candidate: { major: 1, minor: 8, patch: 20, prerelease: undefined },
    base: { major: 1, minor: 9, patch: 0, prerelease: undefined },
    newer: false,
  },
  {
    label: 'an earlier major',
    candidate: { major: 0, minor: 99, patch: 0, prerelease: undefined },
    base: { major: 1, minor: 0, patch: 0, prerelease: undefined },
    newer: false,
  },
  {
    label: 'a release after its prerelease',
    candidate: { major: 9, minor: 0, patch: 0, prerelease: undefined },
    base: { major: 9, minor: 0, patch: 0, prerelease: 'rc' },
    newer: true,
  },
  {
    label: 'a prerelease before its release',
    candidate: { major: 9, minor: 0, patch: 0, prerelease: 'rc' },
    base: { major: 9, minor: 0, patch: 0, prerelease: undefined },
    newer: false,
  },
  {
    label: 'a prerelease after an earlier release',
    candidate: { major: 9, minor: 0, patch: 0, prerelease: 'rc' },
    base: { major: 8, minor: 25, patch: 0, prerelease: undefined },
    newer: true,
  },
  {
    label: 'a later numbered prerelease',
    candidate: { major: 10, minor: 0, patch: 0, prerelease: 'rc.10' },
    base: { major: 10, minor: 0, patch: 0, prerelease: 'rc.2' },
    newer: true,
  },
  {
    label: 'a prerelease with more identifiers',
    candidate: { major: 10, minor: 0, patch: 0, prerelease: 'rc.1' },
    base: { major: 10, minor: 0, patch: 0, prerelease: 'rc' },
    newer: true,
  },
  {
    label: 'a numeric identifier against an alphanumeric one',
    candidate: { major: 10, minor: 0, patch: 0, prerelease: '1' },
    base: { major: 10, minor: 0, patch: 0, prerelease: 'rc' },
    newer: false,
  },
  {
    label: 'a numeric identifier past 2^53',
    candidate: { major: 10, minor: 0, patch: 0, prerelease: 'rc.9007199254740993' },
    base: { major: 10, minor: 0, patch: 0, prerelease: 'rc.9007199254740992' },
    newer: true,
  },
  {
    label: 'the same prerelease',
    candidate: { major: 10, minor: 0, patch: 0, prerelease: 'rc.1' },
    base: { major: 10, minor: 0, patch: 0, prerelease: 'rc.1' },
    newer: false,
  },
])('it compares $label as semver does', (row) => {
  expect(isNewerVersion(row.candidate, row.base)).toStrictEqual(row.newer);
});
