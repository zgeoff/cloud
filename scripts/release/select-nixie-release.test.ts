import { expect, test } from 'bun:test';
import { selectNixieRelease } from './select-nixie-release.ts';

test('it stages both packages with all five images and the upgrade details', () => {
  const identity = { tag: 'v0.7.2', commit: 'a'.repeat(40) };

  const expected = {
    ...identity,
    modelGuestImage: `oven/bun:1.5.0-slim@sha256:${'6'.repeat(64)}`,
    digests: {
      nixie: `sha256:${'1'.repeat(64)}`,
      backup: `sha256:${'2'.repeat(64)}`,
      code: `sha256:${'3'.repeat(64)}`,
      computer: `sha256:${'4'.repeat(64)}`,
      draw: `sha256:${'5'.repeat(64)}`,
    },
  };

  const images = {
    nixie: `ghcr.io/zgeoff/nixie:0.7.2@sha256:${'1'.repeat(64)}`,
    backup: `ghcr.io/zgeoff/nixie-backup:0.7.2@sha256:${'2'.repeat(64)}`,
    code: `ghcr.io/zgeoff/nixie-code:0.7.2@sha256:${'3'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer:0.7.2@sha256:${'4'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render:0.7.2@sha256:${'5'.repeat(64)}`,
  };

  const release = {
    ...identity,
    format: 2 as const,
    version: '0.7.2',
    images,
    since: 'v0.7.1',
    migrations: [{ owner: 'store', name: 'add-index' }],
    settings: { asset: 'config.schema.json' as const, added: ['new'], removed: [] },
  };

  expect(
    selectNixieRelease(release, { ...expected, modelGuestImage: 'oven/bun:latest' }),
  ).toBeInstanceOf(Error);

  expect(selectNixieRelease(release, expected)).toStrictEqual({
    ...release,
    seed: { version: '0.7.2', digest: `sha256:${'1'.repeat(64)}`, commit: identity.commit },
    pins: {
      image: images.nixie,
      backupImage: images.backup,
      codeImage: images.code,
      computerImage: images.computer,
      drawImage: images.draw,
      modelGuestImage: expected.modelGuestImage,
    },
    packages: { '@heynixie/contract': '0.7.2', '@heynixie/pulumi-k8s': '0.7.2' },
  });
});

test.each([
  { format: 1 },
  { tag: 'v0.7.3' },
  { version: '0.7.3' },
  { commit: 'b'.repeat(40) },
  { migrations: undefined },
  { settings: { asset: 'other.json', added: [], removed: [] } },
])('it rejects a mismatched release %j', (change) => {
  const identity = { tag: 'v0.7.2', commit: 'a'.repeat(40) };

  const expected = {
    ...identity,
    modelGuestImage: `oven/bun:1.5.0-slim@sha256:${'6'.repeat(64)}`,
    digests: {
      nixie: `sha256:${'1'.repeat(64)}`,
      backup: `sha256:${'2'.repeat(64)}`,
      code: `sha256:${'3'.repeat(64)}`,
      computer: `sha256:${'4'.repeat(64)}`,
      draw: `sha256:${'5'.repeat(64)}`,
    },
  };

  const images = {
    nixie: `ghcr.io/zgeoff/nixie:0.7.2@sha256:${'1'.repeat(64)}`,
    backup: `ghcr.io/zgeoff/nixie-backup:0.7.2@sha256:${'2'.repeat(64)}`,
    code: `ghcr.io/zgeoff/nixie-code:0.7.2@sha256:${'3'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer:0.7.2@sha256:${'4'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render:0.7.2@sha256:${'5'.repeat(64)}`,
  };

  const release = {
    ...identity,
    format: 2,
    version: '0.7.2',
    images,
    since: 'v0.7.1',
    migrations: [{ owner: 'store', name: 'add-index' }],
    settings: { asset: 'config.schema.json', added: ['new'], removed: [] },
  };

  expect(selectNixieRelease({ ...release, ...change }, expected)).toBeInstanceOf(Error);
});

test.each([
  { backup: undefined },
  { backup: `ghcr.io/zgeoff/nixie-backup:0.7.2@sha256:${'6'.repeat(64)}` },
  { web: `ghcr.io/zgeoff/nixie-web:0.7.2@sha256:${'1'.repeat(64)}` },
  { draw: `ghcr.io/zgeoff/nixie-draw:0.7.2@sha256:${'5'.repeat(64)}` },
  { code: `ghcr.io/other/nixie-code:0.7.2@sha256:${'3'.repeat(64)}` },
  { computer: `ghcr.io/zgeoff/nixie-computer:0.7.2@sha256:${'4'.repeat(63)}` },
  { nixie: `ghcr.io/zgeoff/nixie:0.7.1@sha256:${'1'.repeat(64)}` },
])('it rejects invalid release images %j', (change) => {
  const identity = { tag: 'v0.7.2', commit: 'a'.repeat(40) };

  const expected = {
    ...identity,
    modelGuestImage: `oven/bun:1.5.0-slim@sha256:${'6'.repeat(64)}`,
    digests: {
      nixie: `sha256:${'1'.repeat(64)}`,
      backup: `sha256:${'2'.repeat(64)}`,
      code: `sha256:${'3'.repeat(64)}`,
      computer: `sha256:${'4'.repeat(64)}`,
      draw: `sha256:${'5'.repeat(64)}`,
    },
  };

  const images = {
    nixie: `ghcr.io/zgeoff/nixie:0.7.2@sha256:${'1'.repeat(64)}`,
    backup: `ghcr.io/zgeoff/nixie-backup:0.7.2@sha256:${'2'.repeat(64)}`,
    code: `ghcr.io/zgeoff/nixie-code:0.7.2@sha256:${'3'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer:0.7.2@sha256:${'4'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render:0.7.2@sha256:${'5'.repeat(64)}`,
  };

  const release = {
    ...identity,
    format: 2,
    version: '0.7.2',
    images: { ...images, ...change },
    since: 'v0.7.1',
    migrations: [{ owner: 'store', name: 'add-index' }],
    settings: { asset: 'config.schema.json', added: ['new'], removed: [] },
  };

  expect(selectNixieRelease(release, expected)).toBeInstanceOf(Error);
});
