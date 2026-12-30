import { expect, test } from 'bun:test';
import { findNixieVersion } from './find-nixie-version.ts';

test('it finds the release of the pinned nixie image', () => {
  const text = [
    'config:',
    '  geoff-cloud:nixie:',
    '    image: ghcr.io/zgeoff/nixie:0.74.0@sha256:456a48906e5ae0c444d84860057ad59e52a90ba485eceb64ea9437474372db6f',
    '    phase: v2',
    '    codeImage: ghcr.io/zgeoff/nixie-code:0.74.0@sha256:dff6aeb50936b80cc0e174e3078958c56087aed6e0c16c1df3c22a8555a50a50',
    '    computerImage: ghcr.io/zgeoff/nixie-computer:0.74.0@sha256:dff6aeb50936b80cc0e174e3078958c56087aed6e0c16c1df3c22a8555a50a50',
    '    drawImage: ghcr.io/zgeoff/nixie-render:0.74.0@sha256:dff6aeb50936b80cc0e174e3078958c56087aed6e0c16c1df3c22a8555a50a50',
    '    modelGuestImage: oven/bun:1.5.0-slim@sha256:dff6aeb50936b80cc0e174e3078958c56087aed6e0c16c1df3c22a8555a50a50',
    '',
  ].join('\n');

  expect(findNixieVersion(text)).toBe('0.74.0');
});

test.each([
  { phase: 'unknown' },
  { image: undefined },
  { image: 'ghcr.io/zgeoff/nixie:0.74.0' },
  { image: `ghcr.io/zgeoff/nixie-code:0.74.0@sha256:${'1'.repeat(64)}` },
  { codeImage: `ghcr.io/zgeoff/nixie-code:0.75.0@sha256:${'1'.repeat(64)}` },
  { drawImage: undefined },
  { modelGuestImage: 'oven/bun:latest' },
])('it finds no release when the pins have %j', (change) => {
  const digest = `sha256:${'1'.repeat(64)}`;

  const config = {
    phase: 'v2',
    image: `ghcr.io/zgeoff/nixie:0.74.0@${digest}`,
    codeImage: `ghcr.io/zgeoff/nixie-code:0.74.0@${digest}`,
    computerImage: `ghcr.io/zgeoff/nixie-computer:0.74.0@${digest}`,
    drawImage: `ghcr.io/zgeoff/nixie-render:0.74.0@${digest}`,
    modelGuestImage: `oven/bun:1.5.0-slim@${digest}`,
    ...change,
  };

  expect(findNixieVersion(JSON.stringify({ config: { 'geoff-cloud:nixie': config } }))).toBeNull();
});
