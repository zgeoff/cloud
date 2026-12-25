import { expect, test } from 'bun:test';
import { buildStickybeakConfig } from './build-stickybeak-config.ts';

test("it builds the server's config as a file that parses as YAML, with only the hash of each API token", () => {
  const text = buildStickybeakConfig({
    hostname: 'stickybeak.geoff.cloud',
    repos: [{ name: 'acme/widgets' }, { name: 'acme/gadgets', secrets: ['nixie-model'] }],
    appClientID: 'Iv23liOrchardApp',
    ownerTokenHash: 'a'.repeat(64),
    agentsTokenHash: 'b'.repeat(64),
  });

  expect(Bun.YAML.parse(text)).toStrictEqual({
    apiListen: '0.0.0.0:8417',
    publicURL: 'https://stickybeak.geoff.cloud',
    databasePath: '/data/stickybeak.db',
    tokens: [
      { name: 'owner', sha256: 'a'.repeat(64) },
      { name: 'agents', sha256: 'b'.repeat(64) },
    ],
    repos: [{ name: 'acme/widgets' }, { name: 'acme/gadgets', secrets: ['nixie-model'] }],
    expiry: { default: '24h', cap: '7d' },
    idleAfter: '10m',
    github: {
      appClientID: 'Iv23liOrchardApp',
      appKeyFile: '/etc/stickybeak/github-app-key.pem',
      webhook: { listen: '0.0.0.0:8418', secretFile: '/etc/stickybeak/webhook-secret' },
    },
    machines: {
      kind: 'impz',
      url: 'https://dash.impz.geoff.cloud',
      tokenFile: '/etc/stickybeak/impz-token',
      project: 'previews',
      image: 'stickybeak-machine',
      memoryMiB: 1024,
      maxMemoryMiB: 2048,
      secrets: { 'nixie-model': { impzSecret: 'nixie-preview-model' } },
    },
  });
});
