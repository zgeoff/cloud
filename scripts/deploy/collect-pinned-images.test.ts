import { expect, test } from 'bun:test';
import { collectPinnedImages } from './collect-pinned-images.ts';

test('it collects the pin of each stack image', () => {
  const text = `config:
  geoff-cloud:files:
    image: ghcr.io/zgeoff/cloud-files:a@sha256:1111111111111111111111111111111111111111111111111111111111111111
  geoff-cloud:pepys:
    image: ghcr.io/zgeoff/cloud-pepys:b@sha256:2222222222222222222222222222222222222222222222222222222222222222
  geoff-cloud:boxxy:
    image: ghcr.io/zgeoff/cloud-boxxy:c@sha256:3333333333333333333333333333333333333333333333333333333333333333
`;

  expect(collectPinnedImages(text)).toStrictEqual({
    files:
      'ghcr.io/zgeoff/cloud-files:a@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    pepys:
      'ghcr.io/zgeoff/cloud-pepys:b@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    boxxy:
      'ghcr.io/zgeoff/cloud-boxxy:c@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  });
});

test('it fails when a stack image has no pin', () => {
  expect(collectPinnedImages('config:\n  geoff-cloud:files:\n    hostname: a\n')).toStrictEqual(
    new Error('no image: line of files under geoff-cloud:files'),
  );
});
