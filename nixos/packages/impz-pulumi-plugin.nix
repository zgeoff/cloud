# imp's Pulumi provider plugin for the host's drift check (modules/drift-check.nix), which puts it
# on the unit's PATH so the engine starts it in place of a download. The release ships a glibc-
# linked binary that NixOS cannot start. A compiled Bun program reads its JavaScript from the end of
# its own file, so the build sets only the interpreter, and neither strips nor rewrites anything
# else.
{
  lib,
  stdenv,
  fetchurl,
  patchelf,
}:
let
  version = "8.16.1";
  # the digest GitHub shows for the release's linux-amd64 asset
  sha256 = "c342360abda2b02609aa741ff3f75d3768f20e70d390d43f458b9c4a8d5b49c9";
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
