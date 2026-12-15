# The git mirror service (docs/architecture/compute/git-clone-sources.md): bare mirrors of the public
# GitHub repos a coding session clones, kept on the ZFS dataset tank/git-mirror, and served to imps
# by `git daemon` on a /32 on imp-host's loopback. The atc daemon asks the service, over a Unix
# socket, which clone URL to use. Three units run beside imp-host:
#
# - git-mirror: the service, as its own user in a sandbox that writes only the mirrors' directory,
#   its state and its socket's directory, with no capabilities;
# - git-mirror-netns: a privileged step that binds imp-host's network namespace to a path and adds
#   the /32 to the namespace's loopback. It stops and starts with imp-host, because each start of
#   imp-host makes a new namespace;
# - git-mirror-daemon: `git daemon`, which joins that namespace through NetworkNamespacePath and
#   runs as a user with no write access, with no capabilities, in a root that holds its closure
#   and `dir` read-only, and an access hook that refuses a mirror whose last passing public check
#   is over an hour old.
#
# The dataset is unencrypted, with a quota, and sits in no backup: the service refetches what it
# loses.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.git-mirror;
  topology = import ../topology.nix;

  # the access hook: git daemon passes the service name, then the path of the repository
  accessHook = pkgs.writeShellApplication {
    name = "git-mirror-access-hook";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      repository="$2"
      checked=$(cat "$repository/public-check" 2>/dev/null || true)
      case "$checked" in
        "" | *[!0-9]*)
          echo "the mirror has no passing public check"
          exit 1
          ;;
      esac
      if [ $(($(date +%s) - checked)) -gt ${toString cfg.maxCheckAgeSeconds} ]; then
        echo "the mirror's last public check is too old"
        exit 1
      fi
    '';
  };

  # git ignores safe.directory outside the system and global config, so the daemon reads it from a
  # global file of its own
  daemonGitConfig = pkgs.writeText "git-mirror-daemon.gitconfig" ''
    [safe]
    	directory = ${cfg.directory}/*
  '';

  netnsPath = "/run/git-mirror-netns/imp-host";

  netns = pkgs.writeShellApplication {
    name = "git-mirror-netns";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.util-linux
      pkgs.iproute2
    ];
    text = ''
      pid=0
      for _ in $(seq 1 120); do
        pid=$(${cfg.impHostPidCommand} 2>/dev/null || echo 0)
        [ "$pid" -gt 0 ] && break
        sleep 1
      done
      if [ "$pid" -le 0 ]; then
        echo "git-mirror-netns: imp-host has no running process" >&2
        exit 1
      fi
      mkdir -p "$(dirname ${netnsPath})"
      touch ${netnsPath}
      mount --bind "/proc/$pid/ns/net" ${netnsPath}
      nsenter --net=${netnsPath} ip link set lo up
      nsenter --net=${netnsPath} ip addr replace ${cfg.address}/32 dev lo
    '';
  };

  unmountNetns = pkgs.writeShellScript "git-mirror-netns-stop" ''
    ${pkgs.util-linux}/bin/umount ${netnsPath} || true
  '';

  datasetScript = pkgs.writeShellApplication {
    name = "git-mirror-dataset";
    runtimeInputs = [ config.boot.zfs.package ];
    text = ''
      dataset=${lib.escapeShellArg cfg.dataset.name}
      if ! zfs list -H -o name "$dataset" >/dev/null 2>&1; then
        zfs create -o mountpoint=legacy -o encryption=off "$dataset"
      fi
      [ "$(zfs get -H -o value mountpoint "$dataset")" = legacy ] \
        || { echo "git-mirror-dataset: $dataset has no legacy mountpoint" >&2; exit 1; }
      [ "$(zfs get -H -o value encryption "$dataset")" = off ] \
        || { echo "git-mirror-dataset: $dataset is encrypted" >&2; exit 1; }
      zfs set quota=${cfg.dataset.quota} "$dataset"
    '';
  };

  datasetPool = builtins.head (lib.splitString "/" cfg.dataset.name);

  metricsFile = "${cfg.stateDirectory}/git_mirror.prom";
  copyMetrics = pkgs.writeShellScript "git-mirror-metrics" ''
    ${pkgs.coreutils}/bin/cat ${metricsFile} > ${cfg.textfileDir}/git_mirror.prom
  '';

  socketDirectory = dirOf cfg.socket;
in
{
  options.services.git-mirror = {
    enable = lib.mkEnableOption "the git mirror service and its git daemon";

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ../packages/git-mirror.nix { };
      description = "The package whose bin/git-mirror-service is the service.";
    };

    socket = lib.mkOption {
      type = lib.types.str;
      default = topology.gitMirror.socket;
      description = "The service's oRPC endpoint, a Unix socket.";
    };

    socketGroup = lib.mkOption {
      type = lib.types.str;
      example = "atc";
      description = ''
        The group that may connect to the socket: the atc daemon's. The socket's directory admits
        only this group and the service's user.
      '';
    };

    address = lib.mkOption {
      type = lib.types.str;
      default = topology.gitMirror.address;
      description = "The /32 on imp-host's loopback where git daemon listens.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = topology.gitMirror.port;
      description = "The port of git daemon on that address.";
    };

    directory = lib.mkOption {
      type = lib.types.str;
      default = topology.gitMirror.directory;
      description = "The mountpoint of the mirrors' dataset.";
    };

    stateDirectory = lib.mkOption {
      type = lib.types.str;
      default = "/var/lib/git-mirror-state";
      description = ''
        The service's own state, outside the mirrors' directory: each mirror's last use, the repos
        it skips and the GitHub repo IDs. It must sit directly under /var/lib.
      '';
    };

    maxCheckAgeSeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 3600;
      description = ''
        How old a mirror's last passing public check may be before git daemon stops serving it.
      '';
    };

    githubAPIURL = lib.mkOption {
      type = lib.types.str;
      default = "https://api.github.com";
      description = "GitHub's API, which the service asks for a repo's ID.";
    };

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    metricsInterval = lib.mkOption {
      type = lib.types.str;
      default = "1min";
      description = "How often the service's metrics file is copied to the textfile directory.";
    };

    dataset = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Create tank/git-mirror and mount it at the mirrors' directory. A VM check turns it off
          and mounts a filesystem of its own there.
        '';
      };

      name = lib.mkOption {
        type = lib.types.str;
        default = "tank/git-mirror";
        description = "The dataset: unencrypted, outside every backup.";
      };

      quota = lib.mkOption {
        type = lib.types.str;
        default = "12G";
        description = "The dataset's quota.";
      };
    };

    impHostPidCommand = lib.mkOption {
      type = lib.types.str;
      default = "${config.virtualisation.podman.package}/bin/podman inspect --format '{{.State.Pid}}' imp-host";
      defaultText = lib.literalExpression "podman inspect of the imp-host container";
      description = "A command that prints the process ID of imp-host's container, once it runs.";
    };

    impHostUnit = lib.mkOption {
      type = lib.types.str;
      default = "imp-host.service";
      description = "The unit of imp-host's container, whose network namespace git daemon joins.";
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.git-mirror = {
      isSystemUser = true;
      group = "git-mirror";
    };
    users.groups.git-mirror = { };
    users.users.git-mirror-daemon = {
      isSystemUser = true;
      group = "git-mirror-daemon";
    };
    users.groups.git-mirror-daemon = { };

    # the socket's directory: setgid, so the socket takes the atc group
    systemd.tmpfiles.rules = [
      "d ${socketDirectory} 2750 git-mirror ${cfg.socketGroup} -"
      "f ${cfg.textfileDir}/git_mirror.prom 0644 git-mirror git-mirror -"
    ];

    fileSystems = lib.mkIf cfg.dataset.enable {
      ${cfg.directory} = {
        device = cfg.dataset.name;
        fsType = "zfs";
        options = [
          "nofail"
          "x-systemd.requires=git-mirror-dataset.service"
        ];
      };
    };

    systemd.services.git-mirror-dataset = lib.mkIf cfg.dataset.enable {
      description = "the git mirror's ZFS dataset";
      wantedBy = [ "multi-user.target" ];
      # with no pool the unit stays inactive on a failed dependency, as the other pool units do
      requires = [ "zfs-import-${datasetPool}.service" ];
      wants = [ "zfs-import.target" ];
      after = [
        "zfs-import.target"
        "zfs-import-${datasetPool}.service"
      ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = lib.getExe datasetScript;
      };
    };

    systemd.services.git-mirror = {
      description = "git mirror service";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      unitConfig.RequiresMountsFor = [ cfg.directory ];
      environment = {
        GIT_MIRROR_SOCKET = cfg.socket;
        GIT_MIRROR_DIRECTORY = cfg.directory;
        GIT_MIRROR_STATE_DIRECTORY = cfg.stateDirectory;
        GIT_MIRROR_ADDRESS = cfg.address;
        GIT_MIRROR_PORT = toString cfg.port;
        GIT_MIRROR_GITHUB_API = cfg.githubAPIURL;
        # Bun's transpiler cache would write under HOME on every start; the sources are few
        BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
      };
      serviceConfig = {
        ExecStart = "${cfg.package}/bin/git-mirror-service";
        # the mirrors' directory is a dataset root, which belongs to root until this step
        ExecStartPre = "+${pkgs.coreutils}/bin/install -d -m 0755 -o git-mirror -g git-mirror ${cfg.directory}";
        User = "git-mirror";
        Group = "git-mirror";
        UMask = "0022";
        StateDirectory = lib.removePrefix "/var/lib/" cfg.stateDirectory;
        StateDirectoryMode = "0755";
        ReadWritePaths = [
          cfg.directory
          socketDirectory
        ];
        Restart = "on-failure";
        RestartSec = 5;
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        # ProtectSystem makes /tmp and /var/tmp read-only, and no PrivateTmp gives the service a
        # writable one: the mirrors, the state and the socket's directory are its only writable paths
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

    # the node exporter's textfile directory is no path of the service's sandbox, so a sibling unit
    # copies the metrics file there
    systemd.services.git-mirror-metrics = {
      description = "the git mirror's textfile metrics";
      # the service writes its metrics file on its first answer or upkeep pass, so until then there
      # is nothing to copy
      unitConfig = {
        ConditionPathIsDirectory = cfg.textfileDir;
        ConditionPathExists = metricsFile;
      };
      serviceConfig = {
        Type = "oneshot";
        ExecStart = copyMetrics;
        User = "git-mirror";
        Group = "git-mirror";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ReadWritePaths = [ "${cfg.textfileDir}/git_mirror.prom" ];
        RestrictAddressFamilies = [ "AF_UNIX" ];
      };
    };

    systemd.timers.git-mirror-metrics = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = cfg.metricsInterval;
        OnUnitActiveSec = cfg.metricsInterval;
        AccuracySec = "5s";
      };
    };

    # Binds imp-host's network namespace to a path and adds the address to its loopback. It runs in
    # the host's mount namespace, so the bind is visible to git-mirror-daemon. Each start of imp-host
    # makes a new namespace, so a stop of imp-host stops this unit and each start starts it again.
    systemd.services.git-mirror-netns = {
      description = "the git mirror's address in imp-host's network";
      wantedBy = [
        "multi-user.target"
        cfg.impHostUnit
      ];
      after = [ cfg.impHostUnit ];
      bindsTo = [ cfg.impHostUnit ];
      partOf = [ cfg.impHostUnit ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = lib.getExe netns;
        ExecStop = unmountNetns;
        TimeoutStartSec = "3min";
        Restart = "on-failure";
        RestartSec = 5;
      };
    };

    systemd.services.git-mirror-daemon = {
      description = "git daemon for the git mirror, in imp-host's network";
      # a root of its own that holds the unit's closure from the Nix store and the mirrors, bound
      # in read-only: no other file of the host, such as /etc/machine-id, is there to read
      confinement = {
        enable = true;
        binSh = null;
        # the git config that the environment names, which no command line of the unit mentions
        packages = [ daemonGitConfig ];
      };
      wantedBy = [
        "multi-user.target"
        cfg.impHostUnit
      ];
      after = [ "git-mirror-netns.service" ];
      bindsTo = [ "git-mirror-netns.service" ];
      partOf = [ cfg.impHostUnit ];
      unitConfig.RequiresMountsFor = [ cfg.directory ];
      environment = {
        GIT_CONFIG_GLOBAL = daemonGitConfig;
        GIT_CONFIG_NOSYSTEM = "1";
        HOME = "/var/empty";
      };
      serviceConfig = {
        ExecStart = lib.concatStringsSep " " [
          "${pkgs.git}/bin/git daemon"
          "--listen=${cfg.address} --port=${toString cfg.port}"
          "--base-path=${cfg.directory}"
          "--disable=receive-pack --disable=upload-archive"
          # a mirror's own config can set daemon.receivepack or daemon.uploadarch, which would
          # switch a service back on without this
          "--forbid-override=receive-pack --forbid-override=upload-archive"
          "--access-hook=${lib.getExe accessHook}"
          "--log-destination=stderr"
          # the whitelist of served directories, a prefix match. --strict-paths is no option: git
          # then matches each argument exactly, so every mirror would need naming at start, and the
          # mirrors come and go while the daemon runs
          cfg.directory
        ];
        User = "git-mirror-daemon";
        Group = "git-mirror-daemon";
        NetworkNamespacePath = netnsPath;
        Restart = "on-failure";
        RestartSec = 5;
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateDevices = true;
        BindReadOnlyPaths = [ cfg.directory ];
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
        MemoryDenyWriteExecute = true;
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_UNIX"
        ];
      };
    };
  };
}
