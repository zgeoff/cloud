import { expect, test } from 'bun:test';
import { buildPinnedStackConfig } from './build-pinned-stack-config.ts';

function setupTest() {
  const refs = {
    files:
      'ghcr.io/zgeoff/cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    pepys:
      'ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    boxxy:
      'ghcr.io/zgeoff/cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  };

  const config = `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:1.0.0@sha256:3333333333333333333333333333333333333333333333333333333333333333
  geoff-cloud:files:
    image: ghcr.io/zgeoff/cloud-files:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
    hostname: files.example.test
  geoff-cloud:pepys:
    apiHostname: pepys.example.test
    image: ghcr.io/zgeoff/cloud-pepys:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
  geoff-cloud:boxxy:
    image: ghcr.io/zgeoff/cloud-boxxy:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
    runner: host
`;

  return { refs, config };
}

test('it replaces only the image of each stack image', () => {
  const ctx = setupTest();
  const pinned = buildPinnedStackConfig(ctx.config, ctx.refs);

  expect(pinned).toStrictEqual(
    ctx.config
      .replace(
        'cloud-files:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        'cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
      )
      .replace(
        'cloud-pepys:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        'cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
      )
      .replace(
        'cloud-boxxy:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
        'cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333',
      ),
  );
});

test('it fails when the config has no block for an image', () => {
  const ctx = setupTest();

  const pinned = buildPinnedStackConfig(
    ctx.config.replace('geoff-cloud:boxxy:', 'geoff-cloud:other:'),
    ctx.refs,
  );

  expect(pinned).toStrictEqual(
    new Error('no image: line of boxxy under geoff-cloud:boxxy, or no reference for it'),
  );
});

test('it fails when a reference is missing', () => {
  const ctx = setupTest();

  const pinned = buildPinnedStackConfig(ctx.config, {
    files: ctx.refs.files,
    pepys: ctx.refs.pepys,
  });

  expect(pinned).toStrictEqual(
    new Error('no image: line of boxxy under geoff-cloud:boxxy, or no reference for it'),
  );
});
