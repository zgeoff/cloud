# The alert of a failed host switch: scripts/switch-geoffcloud.sh starts the activation as the
# transient unit switch-geoffcloud with OnFailure=switch-geoffcloud-alert.service, and this unit
# posts to the webhook of the drift check (switch-alert.sh). It runs on the host, so a runner that
# died after it started the switch still alerts. Its credentials file is the drift check's: until
# that file exists, the unit is skipped.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.switch-alert;

  alert = pkgs.writeShellApplication {
    name = "switch-alert";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.curl
      pkgs.gnused
      pkgs.jq
    ];
    text = builtins.readFile ./switch-alert.sh;
  };
in
{
  options.services.switch-alert = {
    enable = lib.mkEnableOption "the Discord alert of a failed host switch";

    credentialsFile = lib.mkOption {
      type = lib.types.str;
      example = "/var/lib/tank-cloud/host-secrets/drift-check/credentials";
      description = ''
        The root-only file of KEY=VALUE lines that holds ALERT_WEBHOOK_URL, which systemd copies
        into the service's credentials at each start.
      '';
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
      description = "alert that a host switch's activation failed";
      environment = {
        HOST_NAME = config.networking.hostName;
        # scripts/host/activate-system.sh appends each switch's commit to switches in this directory
        STATE_DIR = "/var/lib/host-build-lag";
      };
      unitConfig.ConditionPathExists = cfg.credentialsFile;
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe alert;
        LoadCredential = [ "alert:${cfg.credentialsFile}" ];
        DynamicUser = true;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
        ];
      };
    };
  };
}
