import { expect, test } from 'bun:test';
import { parseNixieSandboxManifest } from './parse-nixie-sandbox-manifest.ts';

test('it reads each image of the manifest with its name and the digest its ref pins', () => {
  const pins = {
    model: `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  const result = parseNixieSandboxManifest(
    JSON.stringify(pins),
    JSON.stringify({
      model: pins.model,
      code: pins.code.replace('@', ':0.7.2@'),
      computer: pins.computer.replace('@', ':0.7.2@'),
      draw: pins.draw.replace('@', ':0.7.2@'),
    }),
  );

  expect(result).toStrictEqual({
    ok: true,
    images: [
      {
        name: 'nixie-model-guest-111111111111',
        ref: pins.model,
        digest: `sha256:${'1'.repeat(64)}`,
      },
      { name: 'nixie-code-222222222222', ref: pins.code, digest: `sha256:${'2'.repeat(64)}` },
      {
        name: 'nixie-computer-333333333333',
        ref: pins.computer,
        digest: `sha256:${'3'.repeat(64)}`,
      },
      { name: 'nixie-render-444444444444', ref: pins.draw, digest: `sha256:${'4'.repeat(64)}` },
    ],
  });
});

test.each([
  [{ model: 'oven/bun:latest' }, 'invalid sandbox manifest or image pins'],
  [{ code: undefined }, 'invalid sandbox manifest or image pins'],
  [{ code: 'ghcr.io/zgeoff/nixie-code:0.7.2' }, 'invalid sandbox manifest or image pins'],
  [{ fetch: 'old' }, 'invalid sandbox manifest or image pins'],
  [
    { computer: `ghcr.io/other/nixie-computer@sha256:${'3'.repeat(64)}` },
    'invalid sandbox manifest or image pins',
  ],
  [
    { draw: `ghcr.io/zgeoff/nixie-draw@sha256:${'4'.repeat(64)}` },
    'invalid sandbox manifest or image pins',
  ],
  [
    { draw: `ghcr.io/zgeoff/nixie-render@sha256:${'5'.repeat(64)}` },
    'sandbox image differs from the draw pin',
  ],
])('it rejects unexpected sandbox references %j', (change, error) => {
  const pins = {
    model: `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  };

  const result = parseNixieSandboxManifest(
    JSON.stringify({ ...pins, ...change }),
    JSON.stringify(pins),
  );

  expect(result).toStrictEqual({ ok: false, error });
});

test('it refuses a manifest that lists no image', () => {
  const pins = JSON.stringify({
    model: `oven/bun:1.5.0-slim@sha256:${'1'.repeat(64)}`,
    code: `ghcr.io/zgeoff/nixie-code@sha256:${'2'.repeat(64)}`,
    computer: `ghcr.io/zgeoff/nixie-computer@sha256:${'3'.repeat(64)}`,
    draw: `ghcr.io/zgeoff/nixie-render@sha256:${'4'.repeat(64)}`,
  });

  expect(parseNixieSandboxManifest('{}', pins)).toStrictEqual({
    ok: false,
    error: 'invalid sandbox manifest or image pins',
  });
});

test('it refuses output that is not JSON', () => {
  expect(parseNixieSandboxManifest('error: no manifest\n', '{}')).toStrictEqual({
    ok: false,
    error: 'nixie printed a sandbox manifest that is not JSON',
  });
});
