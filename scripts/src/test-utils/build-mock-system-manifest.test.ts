import { expect, test } from 'bun:test';
import { buildMockSystemManifest } from './build-mock-system-manifest.ts';

test('it holds one line per item, keyed as the host script prints it', () => {
  const keys = buildMockSystemManifest()
    .split('\n')
    .map((line) => line.split(' ')[0]);

  expect(keys).toStrictEqual([
    'kernel',
    'initrd',
    'kernel-params',
    'bootloader',
    'file',
    'unit',
    'unit',
    'unit',
    '',
  ]);
});
