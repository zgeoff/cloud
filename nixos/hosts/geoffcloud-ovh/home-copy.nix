# The nightly copy of the encrypted datasets to the home server (docs/runbooks/home-copy.md). It is on
# the OVH server alone, because a second sender would push its own datasets at the same copies.
{ lib, pkgs, ... }:
{
  imports = [ ../../modules/home-copy-sender.nix ];

  services.home-copy-sender = {
    enable = true;
    receiver.hostPublicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICsnFtupzzLoZeyk+mo5DuYgrGG5n65mhahwMoIG+XYB";
    databaseCopyCommand = [
      (lib.getExe' (pkgs.callPackage ../../packages/impd-db-tools { }) "copy-impd-db-host")
      "nightly"
    ];
  };
}
