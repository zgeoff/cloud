# The sending half of the nightly copy of an encryption root's datasets to the home server
# (docs/runbooks/home-copy.md): a timer runs home-copy-sender.sh, which fills cluster-volumes with
# home-copy-fill.sh, snapshots the datasets and sends each one raw over SSH to
# home-copy-receiver.nix.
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
      pkgs.util-linux
      config.systemd.package
      config.boot.zfs.package
    ];
    text = builtins.readFile ./home-copy-sender.sh;
  };

  fill = pkgs.writeShellApplication {
    name = "home-copy-fill";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.findutils
      pkgs.rsync
      pkgs.util-linux
      config.boot.zfs.package
    ];
    text = builtins.readFile ./home-copy-fill.sh;
  };

  databaseCopy = pkgs.writeShellScript "home-copy-database" ''
    exec ${lib.escapeShellArgs cfg.databaseCopyCommand}
  '';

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
    FILL_TIMEOUT = "20m";
    FILL_COMMAND = lib.getExe fill;
    VOLUMES_MOUNTPOINT = "/var/lib/home-copy/cluster-volumes";
    VOLUMES_QUOTA = cfg.clusterVolumesQuota;
    EXCLUDED_VOLUMES = toString cfg.excludedVolumes;
    MAX_SEND_GIB = toString cfg.maxSendGiB;
  };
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
      default = topology.homeCopy.datasets;
      description = ''
        The children of the encryption root to copy, in the order a run sends them. A run fills the
        one named cluster-volumes from the volume rancher before it sends it. A volume is never
        sent.
      '';
    };

    clusterVolumesQuota = lib.mkOption {
      type = lib.types.str;
      default = "30G";
      description = "The space the dataset cluster-volumes may take.";
    };

    excludedVolumes = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      # pepys' derived store, which it rebuilds from its event log, and Prometheus' history
      default = [
        "*_pepys_store-pepys-host-*"
        "*_observability_prometheus-*"
      ];
      description = ''
        Shell patterns on the names of the folders of k3s/storage that cluster-volumes leaves out. A
        pattern that matches no folder fails the fill of cluster-volumes.
      '';
    };

    maxSendGiB = lib.mkOption {
      type = lib.types.ints.positive;
      default = 10;
      description = "A dataset whose send zfs estimates to be larger than this is not sent.";
    };

    receiver = {
      address = lib.mkOption {
        type = lib.types.str;
        default = topology.tailnet.nodes.geoffcloudHome.address;
        description = "The address of the receiving server.";
      };
      port = lib.mkOption {
        type = lib.types.port;
        default = topology.tailnet.nodes.geoffcloudHome.sshPort;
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
      default = topology.homeCopy.pools;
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
        nightly-<UTC time> of /root/imp-db-backups, with a COPY-INFO file that says
        `integrity ok` for a good copy. After a good copy, the run keeps the newest three good ones
        and removes what is older.
      '';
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
      inherit environment;
      # root, to snapshot and send
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe send;
        # three transfers of 3 hours each, the database copy and the fill of cluster-volumes
        TimeoutStartSec = "10h";
        StateDirectory = "home-copy";
        StateDirectoryMode = "0700";
      };
    };

    # A host that stops in mid-copy leaves the frozen snapshot of k3s's volume, which takes the room
    # that the cluster's writes need. No unit has failed then, so nothing would tell of it, and the
    # next copy can be a day away.
    systemd.services.home-copy-clear = {
      description = "removal of the volume snapshot that an interrupted home copy left";
      wantedBy = [ "multi-user.target" ];
      after = [ "zfs-import.target" ];
      before = [ "home-copy-sender.service" ];
      # a switch must not take the snapshot from under a running copy
      restartIfChanged = false;
      unitConfig.RequiresMountsFor = [ (dirOf cfg.sshKeyFile) ];
      inherit environment;
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = "${lib.getExe send} clear";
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
