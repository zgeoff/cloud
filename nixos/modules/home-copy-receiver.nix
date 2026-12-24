# The receiving half of the nightly copy to the home server (docs/runbooks/home-copy.md): the
# sender's key logs in as root and runs home-copy-receiver.sh and nothing else. Root, because ZFS on
# Linux leaves parts of a receive to root alone.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.home-copy-receiver;

  receive = pkgs.writeShellApplication {
    name = "home-copy-receiver";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.gnused
      config.boot.zfs.package
    ];
    runtimeEnv = {
      PARENT = cfg.parentDataset;
      DATASETS = toString cfg.datasets;
      POOLS = toString cfg.pools;
      QUOTA = cfg.quota;
      KEEP_DAYS = toString cfg.retention.days;
      KEEP_COUNT = toString cfg.retention.count;
    };
    text = builtins.readFile ./home-copy-receiver.sh;
  };
in
{
  options.services.home-copy-receiver = {
    enable = lib.mkEnableOption "receiving the nightly copy of geoffcloud's encrypted datasets";

    parentDataset = lib.mkOption {
      type = lib.types.str;
      default = "bulk/geoffcloud";
      description = "The dataset that holds the copies, made by the first receive.";
    };

    datasets = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "host-secrets"
        "imp-db-backups"
        "rancher"
      ];
      description = "The only dataset names the sender may name.";
    };

    pools = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "rpool"
        "fast"
        "bulk"
      ];
      description = "The pools whose health the sender may ask for.";
    };

    senderPublicKey = lib.mkOption {
      type = lib.types.str;
      example = "ssh-ed25519 AAAA...";
      description = "The public half of the sender's SSH key.";
    };

    quota = lib.mkOption {
      type = lib.types.str;
      default = "3T";
      description = "The space the copies may take, set on the parent dataset at each receive.";
    };

    retention = {
      days = lib.mkOption {
        type = lib.types.ints.unsigned;
        default = 30;
        description = "A copy's snapshot younger than this stays.";
      };
      count = lib.mkOption {
        type = lib.types.ints.positive;
        default = 7;
        description = "The newest snapshots of each copy, which stay however old they are.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    # restrict: no terminal, no forwarding of any kind
    users.users.root.openssh.authorizedKeys.keys = [
      ''restrict,command="${lib.getExe receive}" ${cfg.senderPublicKey}''
    ];
  };
}
