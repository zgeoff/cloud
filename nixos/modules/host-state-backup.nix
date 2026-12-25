# The nightly off-site backup of the host state that no other backup covers
# (docs/runbooks/host-state-backup.md), through nixpkgs' services.restic.backups. It runs as root
# while the services run: host-state-backup.sh puts a consistent copy of each source in the unit's
# runtime directory, which is in memory and which systemd removes when the run ends, and restic
# stores those copies. infra/observability/build-host-state-backup-rules.ts holds the alert on a
# missed backup.
#
# The unit starts only once the three files in secretsDirectory exist, so a switch before they are
# staged skips it: repository (the restic repository), password (its password) and env (the
# credentials of its storage, as an EnvironmentFile).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.host-state-backup;
  topology = import ../topology.nix;
  name = "host-state";
  unit = "restic-backups-${name}";
  stageDirectory = "/run/${unit}/state";

  repositoryFile = "${cfg.secretsDirectory}/repository";
  passwordFile = "${cfg.secretsDirectory}/password";
  environmentFile = "${cfg.secretsDirectory}/env";

  script = pkgs.writeShellApplication {
    name = "host-state-backup";
    runtimeInputs = [
      pkgs.coreutils
      cfg.sqlitePackage
    ];
    text = builtins.readFile ./host-state-backup.sh;
  };

  sources =
    lib.mapAttrsToList (source: path: "database:${source}=${path}") cfg.databases
    ++ lib.mapAttrsToList (source: folder: "json:${source}=${folder}") cfg.jsonDirectories;
in
{
  options.services.host-state-backup = {
    enable = lib.mkEnableOption "the nightly off-site backup of the host state";

    databases = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      example = {
        orders = "/var/lib/orders/orders.db";
      };
      description = ''
        The SQLite databases to back up, each under the name of its folder in the snapshot. A * in
        the folder part of a path must match exactly one folder.
      '';
    };

    jsonDirectories = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      example = {
        orders-settings = "/var/lib/orders";
      };
      description = "The folders whose *.json files to back up, each under its name in the snapshot.";
    };

    secretsDirectory = lib.mkOption {
      type = lib.types.str;
      example = "/var/lib/secrets/host-state-backup";
      description = "The root-only folder that holds the files repository, password and env.";
    };

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    sqlitePackage = lib.mkPackageOption pkgs "sqlite" { };

    package = lib.mkOption {
      type = lib.types.package;
      default = script;
      readOnly = true;
      description = "The script that stages and records a backup, exposed for the flake check.";
    };
  };

  config = lib.mkIf cfg.enable {
    services.restic.backups.${name} = {
      inherit repositoryFile passwordFile environmentFile;
      initialize = true;
      paths = [ stageDirectory ];
      backupPrepareCommand = "STAGE_DIR=${stageDirectory} ${lib.getExe script} stage ${lib.escapeShellArgs sources}";
      pruneOpts = [
        "--keep-daily 7"
        "--keep-weekly 4"
        # restic groups by host too when this is unset, so a new hostname would start a second group,
        # and the last snapshots under the old name would stay for good
        "--group-by paths"
      ];
      timerConfig = {
        # Melbourne's clocks jump from 02:00 to 03:00 once a year, so a time in that hour skips a night
        OnCalendar = "*-*-* 03:30:00 Australia/Melbourne";
        Persistent = true;
      };
    };

    systemd.services.${unit} = {
      unitConfig.ConditionPathExists = [
        repositoryFile
        passwordFile
        environmentFile
      ];
      environment.TEXTFILE_DIR = cfg.textfileDir;
      serviceConfig = {
        RuntimeDirectoryMode = "0700";
        # systemd runs it only after every ExecStart succeeded, the prune among them
        ExecStartPost = "${lib.getExe script} record";
      };
    };
  };
}
