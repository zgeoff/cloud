# imp's Pulumi provider plugin for the host's scheduled drift check (modules/drift-check.nix). The
# engine starts the provider that the state records for impd's secrets and tokens, and it starts a
# pulumi-resource-impz on the unit's PATH before it downloads one. The release's binary is a
# compiled Bun program linked against glibc, so it cannot start on NixOS as it ships: the build
# points its interpreter at the store's glibc loader. The binary keeps its program in its own file,
# so the build changes nothing else, and strips nothing. The pin matches infra's @impz/pulumi, which
# checks/drift-check.nix asserts.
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
