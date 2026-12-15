# The git mirror service (packages/git-mirror), run by nixpkgs' Bun from its TypeScript source,
# beside a node_modules of its runtime dependencies (lib/build-bun-service-source.nix). git is on its
# PATH, for the fetches and the upkeep.
{
  lib,
  bun,
  git,
  fetchurl,
  runCommand,
  writeShellApplication,
}:
let
  src = import ../lib/build-bun-service-source.nix { inherit lib fetchurl runCommand; } {
    name = "git-mirror-service-src";
    root = ../../packages/git-mirror;
    workspace = "packages/git-mirror";
  };
in
writeShellApplication {
  name = "git-mirror-service";
  runtimeInputs = [
    bun
    git
  ];
  # --no-install: a module missing from node_modules fails the start instead of reaching npm
  text = ''
    exec bun --no-install run ${src}/main.ts
  '';
}
