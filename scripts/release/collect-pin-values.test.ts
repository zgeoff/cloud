import { expect, test } from 'bun:test';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { collectPinValues } from './collect-pin-values.ts';

test('it collects each pin line part by pin id and group', () => {
  expect(
    collectPinValues(getReleaseRecord('nixie'), {
      'infra/Pulumi.prod.yaml': `nixie:\n    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}\n    codeImage: ghcr.io/zgeoff/nixie-code:0.7.0@sha256:${'b'.repeat(64)}\n    computerImage: ghcr.io/zgeoff/nixie-computer:0.7.0@sha256:${'b'.repeat(64)}\n    drawImage: ghcr.io/zgeoff/nixie-render:0.7.0@sha256:${'b'.repeat(64)}\n    modelGuestImage: oven/bun:1-slim@sha256:${'b'.repeat(64)}\n    backupImage: ghcr.io/zgeoff/nixie-backup:0.7.0@sha256:${'c'.repeat(64)}\n`,
      'infra/package.json': '{\n  "dependencies": {\n    "@heynixie/pulumi-k8s": "0.7.0"\n  }\n}\n',
    }),
  ).toStrictEqual({
    nixie: {
      version: '0.7.0',
      digest: `sha256:${'a'.repeat(64)}`,
      backupDigest: `sha256:${'c'.repeat(64)}`,
      codeDigest: `sha256:${'b'.repeat(64)}`,
      computerDigest: `sha256:${'b'.repeat(64)}`,
      drawDigest: `sha256:${'b'.repeat(64)}`,
      modelTag: '1-slim',
      modelDigest: `sha256:${'b'.repeat(64)}`,
    },
  });
});

test('it refuses two lines of one pin that hold different values for one group', () => {
  expect(
    collectPinValues(getReleaseRecord('stickybeak'), {
      'infra/Pulumi.prod.yaml': `    image: ghcr.io/zgeoff/stickybeak:0.1.0@sha256:${'1'.repeat(64)}\n    machineImage: ghcr.io/zgeoff/stickybeak-machine:0.0.9@sha256:${'2'.repeat(64)}\n`,
    }),
  ).toStrictEqual(new Error('stickybeak holds 0.1.0 and 0.0.9 for version'));
});

test('it refuses a pin line that the files lack', () => {
  expect(
    collectPinValues(getReleaseRecord('nixie'), {
      'infra/Pulumi.prod.yaml': `nixie:\n    image: ghcr.io/zgeoff/nixie:0.7.0@sha256:${'a'.repeat(64)}\n`,
    }),
  ).toStrictEqual(
    new Error(
      String.raw`infra/Pulumi.prod.yaml has 0 lines that match '^ +backupImage: ghcr\.io/zgeoff/nixie-backup:(?<version>\d+\.\d+\.\d+)@(?<backupDigest>sha256:[0-9a-f]{64})$', want 1`,
    ),
  );
});
