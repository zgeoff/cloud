# Evaluates the system derivation of geoffcloud-onidel, the way back to the Onidel VM, so a change
# that breaks it fails this check while that VM still runs. It writes the derivation's path and
# builds nothing of the host: the path's string context is discarded, so no output of the system
# derivation becomes an input here.
# Run: bun run test:nixos geoffcloud-onidel-eval
{ pkgs, geoffcloudOnidel }:
pkgs.writeText "geoffcloud-onidel-eval" (
  builtins.unsafeDiscardStringContext geoffcloudOnidel.config.system.build.toplevel.drvPath
)
