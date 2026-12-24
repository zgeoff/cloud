# The sending half of the nightly copy of an encryption root's datasets to the home server
# (docs/runbooks/home-copy.md): a timer runs home-copy-sender.sh, which snapshots the datasets and
# sends each one raw over SSH to home-copy-receiver.nix.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.home-copy-sender;
  topology = import ../topology.nix;

  send = pkgs.writeShellApplication {
    name = "home-copy-sender";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.openssh
      config.boot.zfs.package
    ];
    text = builtins.readFile ./home-copy-sender.sh;
  };

  databaseCopy = pkgs.writeShellScript "home-copy-database" ''
    exec ${lib.escapeShellArgs cfg.databaseCopyCommand}
  '';
in
{
  options.services.home-copy-sender = {
    enable = lib.mkEnableOption "the nightly copy of the encrypted datasets to the home server";

    encryptionRoot = lib.mkOption {
      type = lib.types.str;
      default = "tank/cloud";
      description = "The ZFS encryption root that each run snapshots, with all its children.";
    };

    datasets = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "host-secrets"
        "imp-db-backups"
        "rancher"
      ];
      description = "The children of the encryption root to copy, in the order a run sends them.";
    };

    receiver = {
      address = lib.mkOption {
        type = lib.types.str;
        default = topology.tailnet.nodes.geoffcloudHome.address;
        description = "The address of the receiving server.";
      };
      port = lib.mkOption {
        type = lib.types.port;
        default = 22;
        description = "The port of the receiver's SSH server.";
      };
      hostPublicKey = lib.mkOption {
        type = lib.types.str;
        example = "ssh-ed25519 AAAA...";
        description = "The receiver's SSH host public key, the only one the sender accepts.";
      };
    };

    sshKeyFile = lib.mkOption {
      type = lib.types.str;
      default = "/var/lib/tank-cloud/host-secrets/home-copy/ssh-key";
      description = "The private key the sender logs in with, made by hand on an encrypted dataset.";
    };

    pools = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "rpool"
        "fast"
        "bulk"
      ];
      description = "The receiver's pools whose health each run reports.";
    };

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    databaseCopyCommand = lib.mkOption {
      type = lib.types.nullOr (lib.types.listOf lib.types.str);
      default = null;
      example = [
        "/run/current-system/sw/bin/copy-impd-db-host"
        "nightly"
      ];
      description = ''
        A command that makes a fresh database copy before the snapshot, in a directory
        nightly-<UTC time> of /root/imp-db-backups. After a good copy, the run keeps the newest
        three such directories.
      '';
    };

    package = lib.mkOption {
      type = lib.types.package;
      default = send;
      readOnly = true;
      description = "The sender script, exposed for the flake check.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.home-copy-sender = {
      description = "copy of the encrypted datasets to the home server";
      after = [
        "network-online.target"
        "tailscaled.service"
      ];
      wants = [ "network-online.target" ];
      # a switch must neither stop a running copy nor wait for a fresh one
      restartIfChanged = false;
      unitConfig.RequiresMountsFor = [ (dirOf cfg.sshKeyFile) ];
      # what the database copy takes from the host: mountpoint, and podman where the host runs it
      path = [
        pkgs.util-linux
      ]
      ++ lib.optional config.virtualisation.podman.enable config.virtualisation.podman.package;
      environment = {
        HOME = "/root";
        ENCRYPTION_ROOT = cfg.encryptionRoot;
        DATASETS = toString cfg.datasets;
        POOLS = toString cfg.pools;
        RECEIVER_ADDRESS = cfg.receiver.address;
        RECEIVER_PORT = toString cfg.receiver.port;
        KNOWN_HOSTS = pkgs.writeText "home-copy-known-hosts" "home-copy ${cfg.receiver.hostPublicKey}\n";
        SSH_KEY = cfg.sshKeyFile;
        TEXTFILE_DIR = cfg.textfileDir;
        DATABASE_COPY_COMMAND = lib.optionalString (cfg.databaseCopyCommand != null) "${databaseCopy}";
        DATABASE_COPY_DIRECTORY = "/root/imp-db-backups";
        QUERY_TIMEOUT = "2m";
        TRANSFER_TIMEOUT = "3h";
        DATABASE_TIMEOUT = "30m";
      };
      # root, to snapshot and send
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe send;
        # three transfers of 3 hours each, and the database copy
        TimeoutStartSec = "10h";
      };
    };

    systemd.timers.home-copy-sender = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = "*-*-* 03:30:00 Australia/Melbourne";
        Persistent = true;
      };
    };
  };
}
