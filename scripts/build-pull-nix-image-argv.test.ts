import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildPullNixImageArgv } from './build-pull-nix-image-argv.ts';

test('it runs the checked-in pull script with bash, naming the image with -i', () => {
  expect(buildPullNixImageArgv('example.invalid/nix:1.0')).toStrictEqual([
    'bash',
    join(import.meta.dir, 'pull-nix-image.sh'),
    '-i',
    'example.invalid/nix:1.0',
  ]);
});
