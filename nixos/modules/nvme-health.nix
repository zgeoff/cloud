# NVMe drive health: a timer reads each drive's own health log with smartctl and writes it as
# node-exporter textfile metrics (nvme-health.sh), because node-exporter reads no health log itself.
# infra/observability/build-alert-rules.ts holds the alerts that read them.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.nvme-health;
  topology = import ../topology.nix;

  writer = pkgs.writeShellApplication {
    name = "nvme-health";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.jq
      pkgs.smartmontools
    ];
    text = builtins.readFile ./nvme-health.sh;
  };
in
{
  options.services.nvme-health = {
    enable = lib.mkEnableOption "the NVMe drive health textfile metric";

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    package = lib.mkOption {
      type = lib.types.package;
      default = writer;
      readOnly = true;
      description = "The writer script, exposed for the flake check.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.nvme-health = {
      description = "NVMe drive health textfile metric";
      environment.TEXTFILE_DIR = cfg.textfileDir;
      # root, with one capability for the drives' admin commands and one that writes into the textfile
      # directory, which services.impd-local-health owns
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe writer;
        TimeoutStartSec = "2min";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "CAP_SYS_ADMIN CAP_DAC_OVERRIDE";
        DevicePolicy = "closed";
        DeviceAllow = [ "char-nvme r" ];
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateNetwork = true;
        ReadWritePaths = [ cfg.textfileDir ];
      };
    };

    # the alert on a missed check waits 3 hours, so three missed runs
    systemd.timers.nvme-health = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "5min";
        OnUnitActiveSec = "1h";
      };
    };
  };
}
