import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { collectPinFiles } from './collect-pin-files.ts';
import { collectPinTableMismatches } from './collect-pin-table-mismatches.ts';
import { parsePinTable } from './parse-pin-table.ts';
import { pinTableFile } from './pin-table-file.ts';
import { planPinTable } from './plan-pin-table.ts';
import { releaseRegistry } from './release-registry.ts';

function setupTest() {
  const record = getReleaseRecord('nixie');

  const files = {
    [pinTableFile]: JSON.stringify({
      nixie: { version: '2.0.0', digest: `sha256:${'1'.repeat(64)}`, commit: 'a'.repeat(40) },
      'nixie-pulumi-k8s': {},
      'nixie-contract': { version: '0.183.1' },
      'nixie-web': {},
      'nixie-backup': {},
      unrelated: { version: '1.2.3' },
    }),
    'infra/Pulumi.prod.yaml': `config:
  geoff-cloud:nixie:
    phase: v2
    image: ghcr.io/zgeoff/nixie:2.0.0@sha256:${'1'.repeat(64)}
    backupImage: ghcr.io/zgeoff/nixie-backup:2.0.0@sha256:${'2'.repeat(64)}
    codeImage: ghcr.io/zgeoff/nixie-code:2.0.0@sha256:${'3'.repeat(64)}
    computerImage: ghcr.io/zgeoff/nixie-computer:2.0.0@sha256:${'4'.repeat(64)}
    drawImage: ghcr.io/zgeoff/nixie-render:2.0.0@sha256:${'5'.repeat(64)}
    modelGuestImage: oven/bun:1.5.0-slim@sha256:${'6'.repeat(64)}`,
    'infra/package.json': '    "@heynixie/pulumi-k8s": "2.0.0"',
  };

  return { files, records: [record] };
}

test('it keeps an entry the registry lacks after the registry pins', () => {
  expect(
    planPinTable([getReleaseRecord('auto-mode')], {
      'scripts/release/release-pins.json': '{\n  "retired": {\n    "version": "1.0.0"\n  }\n}\n',
      'images/agent/Dockerfile': `ARG AUTO_MODE_VERSION=0.19.4\nARG AUTO_MODE_SHA256=${'e'.repeat(64)}\n`,
    }),
  ).toBe(
    `{\n  "auto-mode": {\n    "version": "0.19.4",\n    "sum": "${'e'.repeat(64)}"\n  },\n  "retired": {\n    "version": "1.0.0"\n  }\n}\n`,
  );
});

test('it keeps a __proto__ entry the registry lacks', () => {
  expect(
    planPinTable([getReleaseRecord('auto-mode')], {
      'scripts/release/release-pins.json': '{\n  "__proto__": {\n    "version": "1.0.0"\n  }\n}\n',
      'images/agent/Dockerfile': `ARG AUTO_MODE_VERSION=0.19.4\nARG AUTO_MODE_SHA256=${'e'.repeat(64)}\n`,
    }),
  ).toBe(
    `{\n  "auto-mode": {\n    "version": "0.19.4",\n    "sum": "${'e'.repeat(64)}"\n  },\n  "__proto__": {\n    "version": "1.0.0"\n  }\n}\n`,
  );
});

test('it rebuilds the table from the checkout and any independently selected release commit', async () => {
  const root = join(import.meta.dir, '..', '..');

  const paths = [...new Set(releaseRegistry.flatMap((record) => collectPinFiles(record)))].filter(
    (path) => path !== 'scripts/release/release-pins.json',
  );

  const contents = await Promise.all(paths.map((path) => readFile(join(root, path), 'utf8')));
  const committed = await readFile(join(root, 'scripts/release/release-pins.json'), 'utf8');

  const files = Object.fromEntries(paths.map((path, index) => [path, contents[index] ?? '']));
  const pins = parsePinTable(committed);

  if (pins instanceof Error) {
    throw pins;
  }

  const commit = pins['nixie']?.['commit'];

  if (commit === undefined) {
    expect(planPinTable([], files)).toBe(committed);

    return;
  }

  const seed = JSON.stringify({
    nixie: { version: pins['nixie']?.['version'], digest: pins['nixie']?.['digest'], commit },
  });

  expect(
    planPinTable(releaseRegistry, { ...files, 'scripts/release/release-pins.json': seed }),
  ).toBe(committed);
});

test('it refuses a table that holds no JSON object', () => {
  expect(
    planPinTable([getReleaseRecord('auto-mode')], {
      'scripts/release/release-pins.json': '["auto-mode"]\n',
      'images/agent/Dockerfile': `ARG AUTO_MODE_VERSION=0.19.4\nARG AUTO_MODE_SHA256=${'e'.repeat(64)}\n`,
    }),
  ).toStrictEqual(new Error('scripts/release/release-pins.json holds no JSON object'));
});

test('it refuses a table that is not JSON', () => {
  expect(
    planPinTable([getReleaseRecord('auto-mode')], {
      'scripts/release/release-pins.json': '{ "auto-mode": \n',
      'images/agent/Dockerfile': `ARG AUTO_MODE_VERSION=0.19.4\nARG AUTO_MODE_SHA256=${'e'.repeat(64)}\n`,
    }),
  ).toStrictEqual(new Error('scripts/release/release-pins.json holds no JSON object'));
});

test('it pins v2 as one release without the old web image or restore lock', () => {
  const ctx = setupTest();
  const records = ctx.records;
  const files = ctx.files;

  expect(records.flatMap((record) => collectPinFiles(record))).toStrictEqual([
    'bun.lock',
    'infra/Pulumi.prod.yaml',
    'infra/package.json',
    pinTableFile,
  ]);

  const table = planPinTable(records, files);

  expect(table).toBe(
    `${JSON.stringify(
      {
        nixie: {
          version: '2.0.0',
          digest: `sha256:${'1'.repeat(64)}`,
          backupDigest: `sha256:${'2'.repeat(64)}`,
          codeDigest: `sha256:${'3'.repeat(64)}`,
          computerDigest: `sha256:${'4'.repeat(64)}`,
          drawDigest: `sha256:${'5'.repeat(64)}`,
          modelTag: '1.5.0-slim',
          modelDigest: `sha256:${'6'.repeat(64)}`,
          commit: 'a'.repeat(40),
        },
        unrelated: { version: '1.2.3' },
      },
      null,
      2,
    )}\n`,
  );

  const checked = { ...files, [pinTableFile]: String(table) };

  expect(collectPinTableMismatches(checked).filter((line) => line.includes('nixie'))).toStrictEqual(
    [],
  );

  const stack = files['infra/Pulumi.prod.yaml'].replace('5'.repeat(64), '7'.repeat(64));

  expect(
    collectPinTableMismatches({
      ...checked,
      'infra/Pulumi.prod.yaml': stack,
    }).filter((line) => line.includes('nixie')),
  ).toStrictEqual([
    `nixie: infra/Pulumi.prod.yaml:8 holds sha256:${'7'.repeat(64)} for drawDigest, but ${pinTableFile} holds sha256:${'5'.repeat(64)}`,
  ]);
});

test('it refuses v2 table generation without a selected commit or with a mismatched kit version', () => {
  const ctx = setupTest();
  const records = ctx.records;
  const files = ctx.files;

  expect(planPinTable(records, { ...files, [pinTableFile]: '{}' })).toStrictEqual(
    new Error('set nixie.commit from the selected v2 release before writing the table'),
  );

  expect(
    planPinTable(records, {
      ...files,
      'infra/package.json': '    "@heynixie/pulumi-k8s": "2.1.0"',
    }),
  ).toStrictEqual(new Error('nixie holds 2.0.0 and 2.1.0 for version'));
});

test.each(['2.0.0', '1'.repeat(64)])('it refuses a stale release seed for %s', (part) => {
  const ctx = setupTest();
  const stale = ctx.files[pinTableFile].replace(part, '9'.repeat(part.length));
  const table = planPinTable(ctx.records, { ...ctx.files, [pinTableFile]: stale });

  expect(table).toStrictEqual(
    new Error('seed nixie version, digest and commit together from the selected release'),
  );
});
