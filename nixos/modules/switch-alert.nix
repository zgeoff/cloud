# The record of a failed host switch: scripts/switch-geoffcloud.sh starts the activation as the
# transient unit switch-geoffcloud with OnFailure=switch-geoffcloud-alert.service, and this unit
# writes when it failed as a node-exporter textfile metric (switch-alert.sh), which the Grafana rule
# HostSwitchFailed reads. It runs on the host, so a runner that died after it started the switch
# still records the failure. It needs no credentials, so a switch in either direction across this
# change keeps a unit that OnFailure= can start.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.switch-alert;
  topology = import ../topology.nix;

  alert = pkgs.writeShellApplication {
    name = "switch-alert";
    runtimeInputs = [ pkgs.coreutils ];
    text = builtins.readFile ./switch-alert.sh;
  };
in
{
  options.services.switch-alert = {
    enable = lib.mkEnableOption "the textfile record of a failed host switch";

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    package = lib.mkOption {
      type = lib.types.package;
      default = alert;
      readOnly = true;
      description = "The alert script, exposed for the flake check.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.switch-geoffcloud-alert = {
      description = "record that a host switch's activation failed";
      environment = {
        TEXTFILE_DIR = cfg.textfileDir;
        # scripts/host/activate-system.sh appends each switch's commit to switches in this directory
        STATE_DIR = "/var/lib/host-build-lag";
      };
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe alert;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        # the record is written in the state folder, which only root can write, then moved in
        ReadWritePaths = [
          cfg.textfileDir
          "/var/lib/host-build-lag"
        ];
        RestrictAddressFamilies = [ "AF_UNIX" ];
      };
    };
  };
}
