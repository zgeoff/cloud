import { expect, test } from 'bun:test';
import { toRefMap } from './to-ref-map.ts';

test('#toRefMap gives an annotated tag its object and its peeled commit', () => {
  expect(
    toRefMap([
      { name: 'refs/heads/main', sha: 'a'.repeat(40), peeled: null },
      { name: 'refs/tags/v1', sha: 'b'.repeat(40), peeled: 'c'.repeat(40) },
    ]),
  ).toStrictEqual(
    new Map([
      ['refs/heads/main', 'a'.repeat(40)],
      ['refs/tags/v1', 'b'.repeat(40)],
      ['refs/tags/v1^{}', 'c'.repeat(40)],
    ]),
  );
});
