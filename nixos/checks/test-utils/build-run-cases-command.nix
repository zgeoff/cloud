# Builds the shell command that runs the cases render-cases.nix rendered, as bun tests, and exits
# non-zero when any case fails. `name` names the data file in the store.
# nixos/checks/test-utils-check.nix tests it.
{ pkgs }:
name: renderedCases:
"CASES_FILE=${pkgs.writeText "${name}-cases.json" renderedCases} ${pkgs.bun}/bin/bun test ${./run-cases.ts}"
