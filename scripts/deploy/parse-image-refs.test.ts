import { expect, test } from 'bun:test';
import { parseImageRefs } from './parse-image-refs.ts';

test('it reads each stack image from its environment variable', () => {
  const refs = parseImageRefs({
    FILES_IMAGE:
      'ghcr.io/zgeoff/cloud-files:abc123@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    PEPYS_IMAGE:
      'ghcr.io/zgeoff/cloud-pepys:0.4.6-abc123@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    BOXXY_IMAGE:
      'ghcr.io/zgeoff/cloud-boxxy:abc123@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  });

  expect(refs).toStrictEqual({
    files:
      'ghcr.io/zgeoff/cloud-files:abc123@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    pepys:
      'ghcr.io/zgeoff/cloud-pepys:0.4.6-abc123@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    boxxy:
      'ghcr.io/zgeoff/cloud-boxxy:abc123@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  });
});

test('it fails and names each image that has no reference', () => {
  const refs = parseImageRefs({
    FILES_IMAGE:
      'ghcr.io/zgeoff/cloud-files:abc123@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    PEPYS_IMAGE: '',
  });

  expect(refs).toStrictEqual(
    new Error(
      [
        'PEPYS_IMAGE is empty: no image of pepys reached the deploy',
        'BOXXY_IMAGE is empty: no image of boxxy reached the deploy',
      ].join('\n'),
    ),
  );
});

test.each([
  ['a reference with no digest', 'ghcr.io/zgeoff/cloud-files:abc123'],
  [
    'a reference of another repository',
    'ghcr.io/zgeoff/cloud-pepys:abc123@sha256:1111111111111111111111111111111111111111111111111111111111111111',
  ],
  ['a digest of the wrong length', 'ghcr.io/zgeoff/cloud-files:abc123@sha256:1111'],
])('it refuses %s', (_title, value) => {
  const refs = parseImageRefs({
    FILES_IMAGE: value,
    PEPYS_IMAGE:
      'ghcr.io/zgeoff/cloud-pepys:abc123@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    BOXXY_IMAGE:
      'ghcr.io/zgeoff/cloud-boxxy:abc123@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  });

  expect(refs).toStrictEqual(
    new Error(`FILES_IMAGE is not ghcr.io/zgeoff/cloud-files:<tag>@sha256:<digest>: ${value}`),
  );
});
