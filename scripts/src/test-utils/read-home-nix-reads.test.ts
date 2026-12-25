import { expect, test } from 'bun:test';
import { createTempDir, writeTreeFiles } from '@zgeoff/testing/fs';
import { readHomeNixReads } from './read-home-nix-reads.ts';

test('it follows the imports of the files the flake lists for the home server', async () => {
  const temp = createTempDir('read-home-nix-reads-');

  await writeTreeFiles(temp.path, {
    'nixos/flake.nix':
      'nixosConfigurations.other = { modules = [ ./hosts/other/configuration.nix ]; };\nnixosConfigurations.geoffcloud-home = { modules = [ ./hosts/home/configuration.nix ]; };\n',
    'nixos/hosts/home/configuration.nix':
      'imports = [ ../../modules/a.nix ];\n# not ../../modules/commented.nix\n',
    'nixos/modules/a.nix': 'text = builtins.readFile ./a.sh;\nsame = import ./a.nix;\n',
  });

  expect(readHomeNixReads(temp.path)).toStrictEqual([
    'nixos/hosts/home/configuration.nix',
    'nixos/modules/a.nix',
    'nixos/modules/a.sh',
  ]);
});
