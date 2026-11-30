import { expect, test } from 'bun:test';
import { pickWantedCommit } from './pick-wanted-commit.ts';

function setupTest() {
  return new Map([
    ['refs/heads/main', 'a'.repeat(40)],
    ['refs/tags/v1', 'c'.repeat(40)],
  ]);
}

test('#pickWantedCommit lets a ref that is a commit ID stand for itself over a pinned commit', () => {
  expect(pickWantedCommit({ ref: 'f'.repeat(40), sha: 'e'.repeat(40) }, setupTest())).toStrictEqual(
    { ok: true, sha: 'f'.repeat(40), branch: null, needsCheck: true },
  );
});

test('#pickWantedCommit lets a pinned commit win over the ref and keeps the ref branch', () => {
  expect(pickWantedCommit({ ref: 'main', sha: 'e'.repeat(40) }, setupTest())).toStrictEqual({
    ok: true,
    sha: 'e'.repeat(40),
    branch: 'main',
    needsCheck: true,
  });
});

test('#pickWantedCommit gives a null branch to a pinned commit whose ref is gone', () => {
  expect(pickWantedCommit({ ref: 'gone', sha: 'e'.repeat(40) }, setupTest())).toStrictEqual({
    ok: true,
    sha: 'e'.repeat(40),
    branch: null,
    needsCheck: true,
  });
});

test('#pickWantedCommit refuses a pinned commit that is not a full commit ID', () => {
  expect(pickWantedCommit({ ref: 'main', sha: '--upload-pack=x' }, setupTest())).toStrictEqual({
    ok: false,
    code: 'invalid_commit',
    reason: 'the pinned commit is not a full commit ID',
  });
});

test('#pickWantedCommit names the commit of a branch, and of a tag with a null branch', () => {
  expect([
    pickWantedCommit({ ref: 'main' }, setupTest()),
    pickWantedCommit({ ref: 'refs/tags/v1' }, setupTest()),
  ]).toStrictEqual([
    { ok: true, sha: 'a'.repeat(40), branch: 'main', needsCheck: false },
    { ok: true, sha: 'c'.repeat(40), branch: null, needsCheck: false },
  ]);
});

test('#pickWantedCommit refuses a missing ref when no commit is pinned', () => {
  expect(pickWantedCommit({ ref: 'gone' }, setupTest())).toStrictEqual({
    ok: false,
    code: 'missing_ref',
    reason: 'the mirror has no branch or tag of that name',
  });
});
