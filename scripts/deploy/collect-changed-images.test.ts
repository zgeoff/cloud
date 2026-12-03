import { expect, test } from 'bun:test';
import { collectChangedImages } from './collect-changed-images.ts';

function setupTest() {
  return { held: { files: 'f1', pepys: 'p1', boxxy: 'b1' } };
}

test('it names the images whose reference differs from the one the stack holds', () => {
  const ctx = setupTest();

  expect(collectChangedImages({ ...ctx.held, pepys: 'p2' }, ctx.held)).toStrictEqual(['pepys']);
});

test('it names none when the stack holds every built image', () => {
  const ctx = setupTest();

  expect(collectChangedImages(ctx.held, ctx.held)).toStrictEqual([]);
});
