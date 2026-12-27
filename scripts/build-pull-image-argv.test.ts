import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildPullImageArgv } from './build-pull-image-argv.ts';

test('it runs the checked-in pull script with bash, naming the image with -i', () => {
  expect(buildPullImageArgv('example.invalid/nix:1.0')).toStrictEqual([
    'bash',
    join(import.meta.dir, 'pull-image.sh'),
    '-i',
    'example.invalid/nix:1.0',
  ]);
});
