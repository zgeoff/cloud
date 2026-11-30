import { expect, test } from 'bun:test';
import { pickFailureKind } from './pick-failure-kind.ts';

test.each([
  ["remote: Repository not found.\nfatal: repository 'https://github.com/a/b/' not found"],
  ['fatal: unable to access: The requested URL returned error: 404'],
  ['fatal: unable to access: The requested URL returned error: 301'],
  ['fatal: unable to access: The requested URL returned error: 308'],
  ['fatal: could not read Username for https://github.com: terminal prompts disabled'],
  ['fatal: Authentication failed for https://github.com/a/b/'],
  ["fatal: '/fixtures/a/b' does not appear to be a git repository"],
])('#pickFailureKind calls %s gone', (stderr) => {
  expect(pickFailureKind(stderr)).toBe('gone');
});

test.each([
  ['fatal: unable to access: Could not resolve host: github.com'],
  ['fatal: unable to access: The requested URL returned error: 503'],
  ['fatal: unable to access: Failed to connect to github.com port 443'],
  [''],
])('#pickFailureKind calls %p unreachable', (stderr) => {
  expect(pickFailureKind(stderr)).toBe('unreachable');
});
