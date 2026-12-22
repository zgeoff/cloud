# Renders a check's cases as the JSON that run-cases.ts runs, one bun test per case, through the
# command build-run-cases-command.nix makes. The data names assert.sh and then each file of
# `sources`, such as wait-for.sh, which the runner sources before every case, so the functions they
# define reach the case. `limitSeconds` is how long one case may run before the runner kills it and
# fails it. It is well above the slowest case, which starts a Pulumi plugin in about 10 s, so a
# loaded runner does not fail it.
#
# A case is { title, script }; the title is the case's name and must start with "it " and hold only
# letters, digits, spaces and , . / : -, and no two cases may share one. It throws the first
# message collect-case-rejections.nix lists for the cases.
# nixos/checks/test-utils-check.nix tests it.
{
  lib,
  sources ? [ ],
  limitSeconds ? 120,
}:
cases:
let
  rejections = import ./collect-case-rejections.nix { inherit lib; } cases;
in
if rejections != [ ] then
  throw (builtins.head rejections)
else
  builtins.toJSON {
    inherit limitSeconds;
    sources = map (file: "${file}") ([ ./assert.sh ] ++ sources);
    cases = map (c: { inherit (c) title script; }) cases;
  }
