# The GitHub mirror (docs/runbooks/github-mirror.md): a bare copy of every repo of one owner that is
# neither a fork nor archived, on the ZFS dataset bulk/github-mirror. Three units:
#
# - github-mirror: github-mirror.sh on an hourly timer, as its own user in a sandbox that writes
#   only the mirrors' directory and its runtime directory. It reads the GitHub App's key through
#   LoadCredential from a root-only file that the operator stages;
# - github-mirror-dataset: makes the dataset when it is missing, and sets its quota;
# - github-mirror-snapshot: takes a snapshot each day as root and keeps the newest 31, so the refs
#   of a force-push or a deleted branch stay readable.
#
# Nothing that boot waits for requires the pool: the mount is nofail, and with the pool missing the
# two timed units fail alone.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.github-mirror;

  directory = "/var/lib/github-mirror";
  dataset = "bulk/github-mirror";
  pool = builtins.head (lib.splitString "/" dataset);
  runtimeDirectory = "/run/github-mirror";
  # one more than 30, so a ref deleted late in a day is still readable 30 days later
  keptSnapshots = 31;
  # the property that marks a snapshot as this module's own, and so one to rotate
  snapshotMark = "github-mirror:daily";

  # the minter of atc's daemon (atc-daemon.nix), which publishes a read-only installation token
  tokenMinter = pkgs.writeShellApplication {
    name = "atc-github-token";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.curl
      pkgs.jq
      pkgs.openssl
    ];
    text = builtins.readFile ./atc-github-token.sh;
  };

  credentialHelper = pkgs.writeShellApplication {
    name = "github-mirror-credential";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      token_file=${runtimeDirectory}/token
    ''
    + builtins.readFile ./atc-git-credential.sh;
  };

  # the only git config the mirror reads. It allows https alone, and keeps git's housekeeping in
  # the run, because systemd kills a detached one when the unit ends
  gitConfig = pkgs.writeText "github-mirror.gitconfig" ''
    [credential "${cfg.gitURL}"]
    	helper =
    	helper = ${lib.getExe credentialHelper}
    [protocol]
    	allow = never
    [protocol "https"]
    	allow = always
    [http]
    	lowSpeedLimit = 1000
    	lowSpeedTime = 120
    [gc]
    	autoDetach = false
    [maintenance]
    	autoDetach = false
  '';

  mirror = pkgs.writeShellApplication {
    name = "github-mirror";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.curl
      pkgs.git
      pkgs.gnugrep
      pkgs.gnused
      pkgs.jq
      tokenMinter
    ];
    text = builtins.readFile ./github-mirror.sh;
  };

  datasetScript = pkgs.writeShellApplication {
    name = "github-mirror-dataset";
    runtimeInputs = [ config.boot.zfs.package ];
    text = ''
      dataset=${dataset}
      if ! zfs list -H -o name "$dataset" >/dev/null 2>&1; then
        zfs create -o mountpoint=legacy "$dataset"
      fi
      [ "$(zfs get -H -o value mountpoint "$dataset")" = legacy ] \
        || { echo "github-mirror-dataset: $dataset has no legacy mountpoint" >&2; exit 1; }
      zfs set quota=${cfg.quota} "$dataset"
    '';
  };

  # one snapshot for each day, so a second run on a day drops no older one
  snapshotScript = pkgs.writeShellApplication {
    name = "github-mirror-snapshot";
    runtimeInputs = [
      config.boot.zfs.package
      pkgs.coreutils
      pkgs.gnused
    ];
    text = ''
      today=${dataset}@github-mirror-$(date -u +%F)
      zfs list -H -t snapshot "$today" >/dev/null 2>&1 || zfs snapshot -o ${snapshotMark}=yes "$today"
      all=$(zfs list -H -t snapshot -o name,${snapshotMark} -s creation -d 1 ${dataset})
      # this unit's own snapshots alone: one made by hand stays, whatever its name
      sed -n 's/\tyes$//p' <<< "$all" | head -n -${toString keptSnapshots} |
        while read -r snapshot; do
          zfs destroy "$snapshot"
        done
    '';
  };

  datasetUnit = "github-mirror-dataset.service";
in
{
  options.services.github-mirror = {
    enable = lib.mkEnableOption "the mirror of an owner's GitHub repos";

    owner = lib.mkOption {
      type = lib.types.str;
      example = "zgeoff";
      description = "The account whose repos are mirrored.";
    };

    appFile = lib.mkOption {
      type = lib.types.str;
      default = "/var/lib/github-mirror-secrets/github-app.json";
      description = ''
        A root-only JSON file with the client_id, installation_id and private_key of a GitHub App
        that reads contents and metadata. The mirror doesn't run while it is missing.
      '';
    };

    apiURL = lib.mkOption {
      type = lib.types.str;
      default = "https://api.github.com";
      description = "GitHub's API.";
    };

    gitURL = lib.mkOption {
      type = lib.types.str;
      default = "https://github.com";
      description = "Where git clones <owner>/<repo>.git from.";
    };

    gitTimeLimit = lib.mkOption {
      type = lib.types.str;
      default = "10m";
      description = ''
        How long one clone, fetch or fsck may take, as `timeout` reads it, so a repo that stalls
        leaves the run its time for the others.
      '';
    };

    quota = lib.mkOption {
      type = lib.types.str;
      default = "50G";
      description = "The quota of the mirrors' dataset, its snapshots included.";
    };

    fileSystem = lib.mkOption {
      type = lib.types.attrs;
      readOnly = true;
      default = {
        device = dataset;
        fsType = "zfs";
        options = [
          "nofail"
          "x-systemd.requires=${datasetUnit}"
        ];
      };
      description = ''
        The mount of the mirrors' dataset, exposed for the flake check, whose VM takes its file
        systems from options of its own.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.github-mirror = {
      isSystemUser = true;
      group = "github-mirror";
    };
    users.groups.github-mirror = { };

    systemd.tmpfiles.rules = [ "d ${dirOf cfg.appFile} 0700 root root -" ];

    fileSystems.${directory} = cfg.fileSystem;

    # the owner clones over SSH, which runs git-upload-pack on this host
    environment.systemPackages = [ pkgs.git ];

    systemd.services.github-mirror-dataset = {
      description = "the GitHub mirror's ZFS dataset";
      # no wantedBy: the mount pulls it in, and a target that wanted it would wait for it at boot
      # with no pool the unit stays inactive on a failed dependency
      requires = [ "zfs-import-${pool}.service" ];
      wants = [ "zfs-import.target" ];
      after = [
        "zfs-import.target"
        "zfs-import-${pool}.service"
      ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = lib.getExe datasetScript;
      };
    };

    systemd.services.github-mirror = {
      description = "mirror the GitHub repos of ${cfg.owner}";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      # with no mount it fails, and never writes to the root disk
      unitConfig = {
        ConditionPathExists = cfg.appFile;
        RequiresMountsFor = [ directory ];
      };
      environment = {
        MIRROR_DIR = directory;
        OWNER = cfg.owner;
        API_URL = cfg.apiURL;
        GIT_URL = cfg.gitURL;
        TOKEN_DIR = runtimeDirectory;
        GIT_TIME_LIMIT = cfg.gitTimeLimit;
        TMPDIR = runtimeDirectory;
        HOME = "/var/empty";
        GIT_CONFIG_GLOBAL = gitConfig;
        GIT_CONFIG_NOSYSTEM = "1";
        GIT_TERMINAL_PROMPT = "0";
      };
      serviceConfig = {
        Type = "oneshot";
        # the mirrors' directory is a dataset root, which belongs to root until this step
        ExecStartPre = "+${pkgs.coreutils}/bin/install -d -m 0755 -o github-mirror -g github-mirror ${directory}";
        ExecStart = lib.getExe mirror;
        User = "github-mirror";
        Group = "github-mirror";
        # other users of the host read last-success, and no mirror
        UMask = "0027";
        LoadCredential = [ "app:${cfg.appFile}" ];
        RuntimeDirectory = baseNameOf runtimeDirectory;
        RuntimeDirectoryMode = "0700";
        ReadWritePaths = [ directory ];
        # under the hour that the token lasts
        TimeoutStartSec = "55min";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        ProtectProc = "invisible";
        ProcSubset = "pid";
        RestrictSUIDSGID = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        LockPersonality = true;
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
        ];
      };
    };

    systemd.timers.github-mirror = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = "hourly";
        Persistent = true;
      };
    };

    systemd.services.github-mirror-snapshot = {
      description = "the GitHub mirror's daily snapshot";
      requires = [ datasetUnit ];
      after = [ datasetUnit ];
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe snapshotScript;
      };
    };

    systemd.timers.github-mirror-snapshot = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = "daily";
        Persistent = true;
      };
    };
  };
}
