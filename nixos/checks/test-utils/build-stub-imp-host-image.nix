# A stand-in imp-host image for the impd-restore rehearsal: busybox, whose command only sleeps,
# with an `impz info` that prints only the version, and a /tmp, where copy-impd-db-host makes
# its work directory. Given a tag, it returns { archive, layout, ref, digestRef }: the image as a
# docker save archive, which imp's module loads through services.imp.imageArchive in place of a
# pull, the image as an OCI layout, the reference geoffcloud would pin it by,
# ghcr.io/zgeoff/imp-host:<tag>@<digest>, whose digest is the layout's manifest digest, the one a
# registry serves it under once skopeo copies it with --preserve-digests, and the name Podman
# gives the image pulled by that reference, ghcr.io/zgeoff/imp-host@<digest>: Podman drops the tag
# of a reference that also holds a digest. Reading that digest at evaluation is import from
# derivation.
#
# What it assumes of the real image, which nixos/checks/test-utils-check.nix pins to the
# flake's imp input: imp's module runs imp-host from the image's own command; and `impz info --json`
# prints JSON with the version in its version field, where `impz info` prints text, with the version
# first. The real one prints more; copy-impd-db-host reads only the version. Once a file /json-only
# exists in the container, impz answers as from its new command layout on: `impz info` prints JSON,
# and --json is an unknown flag, which exits 2 with its error as JSON.
{ pkgs }:
tag:
let
  impz = pkgs.writeTextFile {
    name = "impz-standin";
    destination = "/usr/local/bin/impz";
    executable = true;
    text = ''
      #!/bin/sh
      if [ "$*" = "info --json" ] && [ -e /json-only ]; then echo '{"error":{"kind":"usage","message":"unknown flag --json for info (see --help)"}}' >&2; exit 2; fi
      if [ "$*" = "info --json" ] || { [ "$*" = info ] && [ -e /json-only ]; }; then echo '{"version":"${tag}"}'; exit 0; fi
      if [ "$*" != info ]; then echo "unexpected: impz $*" >&2; exit 97; fi
      echo 'version     ${tag}'
    '';
  };
  image = pkgs.dockerTools.buildImage {
    name = "ghcr.io/zgeoff/imp-host";
    inherit tag;
    copyToRoot = pkgs.buildEnv {
      name = "imp-host-standin-root";
      paths = [
        pkgs.busybox
        impz
      ];
      pathsToLink = [
        "/bin"
        "/usr/local/bin"
      ];
    };
    extraCommands = "mkdir -m 1777 tmp";
    config.Cmd = [
      "sleep"
      "infinity"
    ];
  };
  layout = pkgs.runCommand "imp-host-${tag}-oci" { nativeBuildInputs = [ pkgs.skopeo ]; } ''
    skopeo --insecure-policy copy docker-archive:${image} oci:$out:${tag}
  '';
  digest = (builtins.head (pkgs.lib.importJSON "${layout}/index.json").manifests).digest;
in
{
  archive = image;
  inherit layout;
  ref = "ghcr.io/zgeoff/imp-host:${tag}@${digest}";
  digestRef = "ghcr.io/zgeoff/imp-host@${digest}";
}
