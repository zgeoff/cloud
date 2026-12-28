{
  config,
  lib,
  pkgs,
  ...
}:
let
  grow = pkgs.writeShellApplication {
    name = "grow-cluster-storage";
    runtimeInputs = [
      config.boot.zfs.package
      pkgs.coreutils
      pkgs.e2fsprogs
      pkgs.gawk
      pkgs.util-linux
    ];
    text = builtins.readFile ./grow-cluster-storage.sh;
  };
in
{
  options.services.clusterStorage.minimumSizeGiB = lib.mkOption {
    type = lib.types.ints.between 1 2147483647;
    description = "Minimum size of the existing k3s volume in GiB. Lowering it never shrinks the disk.";
  };

  # Run on boot and when a switch changes the minimum. A refusal must leave k3s running.
  config.systemd.services.grow-cluster-storage = {
    description = "Grow the mounted k3s volume to its configured minimum";
    wantedBy = [
      "multi-user.target"
      "tank-cloud.target"
    ];
    unitConfig.RequiresMountsFor = [ "/var/lib/rancher" ];
    environment = {
      MINIMUM_GIB = toString config.services.clusterStorage.minimumSizeGiB;
      EVICT_HIGH = toString config.services.imp.settings.IMP_IMAGE_EVICT_HIGH_PERCENT;
    };
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = lib.getExe grow;
    };
  };
}
