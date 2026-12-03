import { expect, test } from 'bun:test';
import { pickAppliedImages } from './pick-applied-images.ts';

function setupTest() {
  return { pinnedImages: { files: 'pinned' }, images: { files: 'recorded' } };
}

test('it picks the images of the apply that the deployed tag names', () => {
  const ctx = setupTest();

  const picked = pickAppliedImages({
    deployedCommit: 'aaa',
    record: { commit: 'aaa', images: ctx.images },
    pinnedImages: ctx.pinnedImages,
  });

  expect(picked).toStrictEqual(ctx.images);
});

test('it picks the pins when the tag has moved past the recorded apply', () => {
  const ctx = setupTest();

  const picked = pickAppliedImages({
    deployedCommit: 'bbb',
    record: { commit: 'aaa', images: ctx.images },
    pinnedImages: ctx.pinnedImages,
  });

  expect(picked).toStrictEqual(ctx.pinnedImages);
});

test('it picks the pins when no apply is recorded', () => {
  const ctx = setupTest();

  const picked = pickAppliedImages({
    deployedCommit: 'aaa',
    record: undefined,
    pinnedImages: ctx.pinnedImages,
  });

  expect(picked).toStrictEqual(ctx.pinnedImages);
});
