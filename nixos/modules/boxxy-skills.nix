# The skills folders (docs/architecture/compute/coding-sessions.md#skills-folders): a timer runs
# boxxy-skills.sh every ten minutes, and once at boot, as a user of its own. The script keeps a
# read-only checkout of zgeoff/skills at each commit that hq's recipes may pin, in
# /var/lib/boxxy-skills/<commit>/, which the atc daemon hands to the agent sessions it starts, and
# the link /var/lib/boxxy-skills/current to the newest one.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.boxxy-skills;
  topology = import ../topology.nix;

  keep = pkgs.writeShellApplication {
    name = "boxxy-skills";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.findutils
      pkgs.gawk
      pkgs.git
      pkgs.gnugrep
      pkgs.gnutar
    ];
    text = builtins.readFile ./boxxy-skills.sh;
  };

  # node-exporter's textfile folder belongs to another unit's user, so this step runs as root, after
  # a run that succeeded; the BoxxySkillsStale alert fires when the timestamp stops moving
  writeSuccess = pkgs.writeShellApplication {
    name = "boxxy-skills-success";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      tmp=$(mktemp -p "${cfg.textfileDir}" .boxxy_skills.XXXXXX)
      cat > "$tmp" <<EOF
      # HELP boxxy_skills_last_success_timestamp_seconds When the skills folders last updated without a failure.
      # TYPE boxxy_skills_last_success_timestamp_seconds gauge
      boxxy_skills_last_success_timestamp_seconds $(date +%s)
      EOF
      chmod 0644 "$tmp"
      mv "$tmp" "${cfg.textfileDir}/boxxy_skills.prom"
    '';
  };
in
{
  options.services.boxxy-skills = {
    enable = lib.mkEnableOption "the skills folders of the atc daemon";

    repoURL = lib.mkOption {
      type = lib.types.str;
      default = "https://github.com/zgeoff/skills";
      description = "The public repo that holds the skills.";
    };

    branch = lib.mkOption {
      type = lib.types.str;
      default = "main";
      description = "The branch whose commits hq's recipes pin.";
    };

    keepDays = lib.mkOption {
      type = lib.types.ints.positive;
      default = 60;
      description = "How many days back a commit keeps its folder, by committer date.";
    };

    keepNewest = lib.mkOption {
      type = lib.types.ints.positive;
      default = 20;
      description = "How many of the newest commits keep a folder, whatever their age.";
    };

    interval = lib.mkOption {
      type = lib.types.str;
      default = "10min";
      description = "How often the timer fetches.";
    };

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    package = lib.mkOption {
      type = lib.types.package;
      default = keep;
      readOnly = true;
      description = "The script that keeps the folders, exposed for the flake check.";
    };

    successPackage = lib.mkOption {
      type = lib.types.package;
      default = writeSuccess;
      readOnly = true;
      description = "The script that records a run that succeeded, exposed for the flake check.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = dirOf topology.boxxy.skillsRoot == "/var/lib";
        message = "topology boxxy.skillsRoot must sit directly under /var/lib, where StateDirectory puts it";
      }
    ];

    users.users.boxxy-skills = {
      isSystemUser = true;
      group = "boxxy-skills";
    };
    users.groups.boxxy-skills = { };

    systemd.services.boxxy-skills = {
      description = "skills folders for the atc daemon";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      environment = {
        REPO_URL = cfg.repoURL;
        BRANCH = cfg.branch;
        KEEP_DAYS = toString cfg.keepDays;
        KEEP_NEWEST = toString cfg.keepNewest;
        STATE_DIR = topology.boxxy.skillsRoot;
        # git reads no config of the host
        HOME = "/var/empty";
        GIT_CONFIG_NOSYSTEM = "1";
      };
      # the daemon, which runs as atc, only reads the folders; this unit writes its state directory
      # alone and reaches only the network
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe keep;
        ExecStartPost = "+${lib.getExe writeSuccess}";
        User = "boxxy-skills";
        Group = "boxxy-skills";
        UMask = "0022";
        StateDirectory = baseNameOf topology.boxxy.skillsRoot;
        StateDirectoryMode = "0755";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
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

    systemd.timers.boxxy-skills = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "1min";
        OnUnitActiveSec = cfg.interval;
        AccuracySec = "1min";
      };
    };
  };
}
