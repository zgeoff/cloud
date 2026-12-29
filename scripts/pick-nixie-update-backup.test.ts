import { expect, test } from 'bun:test';
import { pickNixieUpdateBackup } from './pick-nixie-update-backup.ts';

test.each([
  ['a missing StatefulSet', undefined, 'first-install', ''],
  ['the image that runs', 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb', 'unchanged', ''],
  ['another image', 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa', 'needed', ''],
  ['another digest of the release', 'ghcr.io/zgeoff/nixie:2.0.0@sha256:aa', 'needed', ''],
  ['a waiver for the release', 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa', 'waived', '2.0.0'],
  ['a waiver for an earlier release', 'ghcr.io/zgeoff/nixie:1.0.0@sha256:aa', 'needed', '1.0.0'],
] as const)('it decides on %s', (_name, liveImage, expected, updateWithoutBackup) => {
  const targetImage = 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb';

  expect(pickNixieUpdateBackup({ liveImage, targetImage, updateWithoutBackup })).toBe(expected);
});
