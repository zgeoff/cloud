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
    'nixos/flake.lock',
    'nixos/flake.nix',
    'nixos/hosts/home/configuration.nix',
    'nixos/modules/a.nix',
    'nixos/modules/a.sh',
  ]);
});

test('it reads a package that a module names by its directory', async () => {
  const temp = createTempDir('read-home-nix-reads-');

  await writeTreeFiles(temp.path, {
    'nixos/flake.nix':
      'nixosConfigurations.geoffcloud-home = { modules = [ ./hosts/home/configuration.nix ]; };\n',
    'nixos/hosts/home/configuration.nix': 'tools = callPackage ../../packages/tools { };\n',
    'nixos/packages/tools/default.nix': 'text = builtins.readFile ./restore.sh;\n',
  });

  expect(readHomeNixReads(temp.path)).toStrictEqual([
    'nixos/flake.lock',
    'nixos/flake.nix',
    'nixos/hosts/home/configuration.nix',
    'nixos/packages/tools',
    'nixos/packages/tools/default.nix',
    'nixos/packages/tools/restore.sh',
  ]);
});

test('it reads the config of a host that the flake takes a value from, and not its imports', async () => {
  const temp = createTempDir('read-home-nix-reads-');

  await writeTreeFiles(temp.path, {
    'nixos/flake.nix':
      'nixosConfigurations.geoffcloud-home = { modules = [ ./hosts/home/configuration.nix { image = self.nixosConfigurations.other.config.image; } ]; };\n',
    'nixos/hosts/home/configuration.nix': '{ }\n',
    'nixos/hosts/other/configuration.nix': 'imports = [ ../../modules/other.nix ];\n',
  });

  expect(readHomeNixReads(temp.path)).toStrictEqual([
    'nixos/flake.lock',
    'nixos/flake.nix',
    'nixos/hosts/home/configuration.nix',
    'nixos/hosts/other/configuration.nix',
  ]);
});
