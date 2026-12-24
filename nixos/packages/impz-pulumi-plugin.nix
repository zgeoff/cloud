# imp's Pulumi provider plugin for the host's drift check (modules/drift-check.nix), which puts it
# on the unit's PATH so the engine starts it in place of a download. The release ships a glibc-
# linked binary that NixOS cannot start. A compiled Bun program reads its JavaScript from the end of
# its own file, so the build sets only the interpreter, and neither strips nor rewrites anything
# else.
#
# The release check moves `version` and `sha256` with @impz/pulumi in infra/package.json, in the
# bump pull request for each imp release (scripts/release/release-registry.ts); Renovate leaves
# the package to it. Keep each of the two lines alone on its line, as its pattern there expects.
{
  lib,
  stdenv,
  fetchurl,
  patchelf,
}:
let
  version = "9.0.0-rc.10";
  # the digest GitHub shows for the release's linux-amd64 asset
  sha256 = "3fe9ad2d49ef31dd906ae8c6a52831871e134f49d03cbd269440895344b62262";
in
stdenv.mkDerivation {
  pname = "pulumi-resource-impz";
  inherit version;

  src = fetchurl {
    url = "https://github.com/zgeoff/impz/releases/download/v${version}/pulumi-resource-impz-v${version}-linux-amd64.tar.gz";
    inherit sha256;
  };
  sourceRoot = ".";

  nativeBuildInputs = [ patchelf ];
  dontStrip = true;
  dontPatchELF = true;
  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    install -Dm755 pulumi-resource-impz $out/bin/pulumi-resource-impz
    patchelf --set-interpreter "$(cat $NIX_CC/nix-support/dynamic-linker)" \
      $out/bin/pulumi-resource-impz
    runHook postInstall
  '';

  meta = {
    description = "imp's Pulumi provider plugin";
    homepage = "https://github.com/zgeoff/impz";
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    mainProgram = "pulumi-resource-impz";
    platforms = [ "x86_64-linux" ];
  };
}
