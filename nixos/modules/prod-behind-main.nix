# How far the prod apply lags behind main, as a node-exporter textfile metric (prod-behind-main.sh),
# which the Grafana rule ProdBehindMain reads. It replaces the Discord post that a held `Main` run
# made, so a held or failed apply that nobody answers still reaches an agent.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.prod-behind-main;
  topology = import ../topology.nix;

  # beside the collector's folder, under the one path the unit may write besides its state, so the
  # metric's rename stays on one mount: systemd mounts each writable path on its own
  stagingDir = "${dirOf cfg.textfileDir}/prod-behind-main";

  check = pkgs.writeShellApplication {
    name = "prod-behind-main";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.git
      pkgs.gnused
    ];
    text = builtins.readFile ./prod-behind-main.sh;
  };
in
{
  options.services.prod-behind-main = {
    enable = lib.mkEnableOption "the textfile metric of how far the prod apply lags behind main";

    repoURL = lib.mkOption {
      type = lib.types.str;
      default = "https://github.com/zgeoff/cloud.git";
      description = "The repo whose main and deployed/prod tag the check compares.";
    };

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    interval = lib.mkOption {
      type = lib.types.str;
      default = "15min";
      description = "How often the timer checks.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.tmpfiles.rules = [ "d ${stagingDir} 0700 root root -" ];

    systemd.services.prod-behind-main = {
      description = "prod apply lag behind main textfile metric";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      environment = {
        REPO_URL = cfg.repoURL;
        STATE_DIR = "/var/lib/prod-behind-main";
        HOME = "/var/lib/prod-behind-main";
        TEXTFILE_DIR = cfg.textfileDir;
        STAGING_DIR = stagingDir;
        # the paths whose change needs an apply, which the release's decision reads too
        PULUMI_INPUTS_FILE = "${../../scripts/pulumi-inputs.txt}";
      };
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe check;
        # a fetch that hangs ends before the next tick, so the timer starts a fresh check
        TimeoutStartSec = "10min";
        StateDirectory = "prod-behind-main";
        StateDirectoryMode = "0700";
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ReadWritePaths = [ (dirOf cfg.textfileDir) ];
      };
    };

    systemd.timers.prod-behind-main = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "5min";
        OnUnitActiveSec = cfg.interval;
        AccuracySec = "1min";
      };
    };
  };
}
