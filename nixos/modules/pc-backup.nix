# The server's half of the PC's backups (docs/runbooks/pc-backup.md): a restic repository on the ZFS
# dataset bulk/pc-backup, which the PC writes over SSH. restic on the PC speaks to rclone through
# SSH's stdin and stdout, so nothing here listens, and rclone runs append-only, so the PC adds
# snapshots and removes none. No backup puts the repository's password on this host: the owner types
# it into restic here only to prune. Two units:
#
# - pc-backup-dataset: makes the dataset when it is missing, and sets its quota;
# - pc-backup-repo: makes the repository's directory once the dataset is mounted.
#
# Nothing that boot waits for requires the pool: the mount is nofail, and with the pool missing the
# PC's connection fails alone.
{
  config,
  lib,
  pkgs,
  utils,
  ...
}:
let
  cfg = config.services.pc-backup;

  directory = "/var/lib/pc-backup";
  repository = "${directory}/repo";
  dataset = "bulk/pc-backup";
  pool = builtins.head (lib.splitString "/" dataset);
  mountUnit = "${utils.escapeSystemdPath directory}.mount";

  # the one command that the PC's key runs, whatever the PC asks for
  serve = pkgs.writeShellApplication {
    name = "pc-backup-serve";
    runtimeInputs = [
      pkgs.rclone
      pkgs.util-linux
    ];
    text = ''
      # with no mount it fails, and never writes to the root disk
      mountpoint -q ${directory} \
        || { echo "pc-backup: ${directory} is not mounted" >&2; exit 1; }
      # one session at a time: rclone's append-only check guards no write of another process, so two
      # sessions could write one object, the second over the first. The lock is on the directory
      # itself, so it adds no file, and rclone holds it until it exits
      exec 9< ${repository}
      flock --wait 30 9 \
        || { echo "pc-backup: another session has the repository: run it again when that one ends" >&2; exit 1; }
      # /dev/null: the repository is a local path, so rclone needs no remote
      exec rclone --config /dev/null serve restic --stdio --append-only ${repository}
    '';
  };

  datasetScript = pkgs.writeShellApplication {
    name = "pc-backup-dataset";
    runtimeInputs = [ config.boot.zfs.package ];
    text = ''
      dataset=${dataset}
      if ! zfs list -H -o name "$dataset" >/dev/null 2>&1; then
        zfs create -o mountpoint=legacy "$dataset"
      fi
      [ "$(zfs get -H -o value mountpoint "$dataset")" = legacy ] \
        || { echo "pc-backup-dataset: $dataset has no legacy mountpoint" >&2; exit 1; }
      zfs set quota=${cfg.quota} "$dataset"
    '';
  };

  datasetUnit = "pc-backup-dataset.service";
in
{
  options.services.pc-backup = {
    enable = lib.mkEnableOption "the receiving end of the PC's restic backups";

    clientPublicKey = lib.mkOption {
      type = lib.types.singleLineStr;
      example = "ssh-ed25519 AAAA... pc-backup";
      description = "The SSH public key that the PC backs up with.";
    };

    quota = lib.mkOption {
      type = lib.types.str;
      default = "1T";
      description = "The quota of the backups' dataset.";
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
        The mount of the backups' dataset, exposed for the flake check, whose VM takes its file
        systems from options of its own.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.pc-backup = {
      isSystemUser = true;
      group = "pc-backup";
      # sshd runs the forced command through the user's shell
      useDefaultShell = true;
      # nothing to write to, and no file of the user's own for sshd or a shell to read
      home = "/var/empty";
      openssh.authorizedKeys.keys = [
        ''restrict,command="${lib.getExe serve}" ${cfg.clientPublicKey}''
      ];
    };
    users.groups.pc-backup = { };

    # after every other line of sshd's config, because a Match block takes all that follows it. The
    # client-alive lines end a dead connection's session, which would hold the repository's lock
    services.openssh.extraConfig = lib.mkAfter ''
      Match User pc-backup
        DisableForwarding yes
        PermitTTY no
        ClientAliveInterval 30
        ClientAliveCountMax 4
      Match all
    '';

    fileSystems.${directory} = cfg.fileSystem;

    # the owner prunes the repository on this host
    environment.systemPackages = [ pkgs.restic ];

    systemd.services.pc-backup-dataset = {
      description = "the PC backups' ZFS dataset";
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

    # not a tmpfiles rule, which would make the directory on the root disk with no pool
    systemd.services.pc-backup-repo = {
      description = "the PC backups' repository directory";
      # each start of the mount runs it
      wantedBy = [ mountUnit ];
      after = [ mountUnit ];
      unitConfig.RequiresMountsFor = [ directory ];
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${pkgs.coreutils}/bin/install -d -m 0700 -o pc-backup -g pc-backup ${repository}";
      };
    };
  };
}
