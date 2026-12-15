# The preview service (packages/preview), run by nixpkgs' Bun from its TypeScript source, beside a
# node_modules of its runtime dependencies (lib/build-bun-service-source.nix).
{
  lib,
  bun,
  fetchurl,
  runCommand,
  writeShellApplication,
}:
let
  src = import ../lib/build-bun-service-source.nix { inherit lib fetchurl runCommand; } {
    name = "preview-service-src";
    root = ../../packages/preview;
    workspace = "packages/preview";
  };
in
writeShellApplication {
  name = "preview-service";
  runtimeInputs = [ bun ];
  # --no-install: a module missing from node_modules fails the start instead of reaching npm
  text = ''
    exec bun --no-install run ${src}/main.ts
  '';
}
