# The scheduled drift check (docs/runbooks/prod-apply.md): a daily timer runs a preview-only
# refresh of prod on the host, so the Pulumi passphrase and the state's read token never reach a
# GitHub runner. scripts/run-host-drift-check.ts runs it, with the repo's check script beside it,
# and root records the outcome as textfile metrics after each run
# (scripts/record-drift-check-outcome.ts). The
# service reads its credentials file through systemd's credentials and starts only once that file
# exists, so a switch before scripts/install-drift-check-credentials.ts installs it skips the check
# instead of failing it.
#
# The check holds the prod lock, which the `release` job also takes, so neither uses the state while the
# other does (scripts/hold-prod-lock.ts). The dynamic user cannot read k3s's admin kubeconfig, so
# root takes the lock before the check and releases it after, with scripts/hold-host-prod-lock.ts
# in ExecStartPre and ExecStopPost. The take writes its status to the service's runtime directory,
# where scripts/run-host-drift-check.ts reads it. Both run with `-`, so a take that fails still
# leaves the check to record the failure, and a release that fails leaves the run's status as
# it is: the lease runs out on its own.
#
# The check runs from a tree in the store with the layout the scripts expect: scripts/, infra/
# with the project file and a stack file that holds only the state's encryption salt, and
# provider/bin with the Onidel provider that the project file names. A refresh that runs no
# program reads no other stack setting, so a change to the stack's config leaves the tree as it
# is. Pulumi keeps the plugins it downloads under the service's state directory, and starts imp's
# provider plugin from the unit's PATH, because the release's binary cannot start on NixOS.
#
# systemd mounts a dynamic user's state directory as an ID-mapped mount with noexec, so a plugin
# there fails to start with `fork/exec …: permission denied`. ExecPaths clears noexec on that mount,
# which systemd makes at /var/lib/private/drift-check inside the service's namespace.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.drift-check;
  stateDir = "/var/lib/drift-check";
  lockStatusFile = "/run/drift-check/lock-status";
  outcomeRecordFile = "/run/drift-check/outcome";
  # where root writes the textfile record before it moves it in: only root can write it, so the
  # textfile folder's owner can't reach root's write
  stagingDir = "/var/lib/drift-check-record";
  topology = import ../topology.nix;

  # --no-install: an import that is missing from the tree fails the start instead of reaching npm
  bun = "${pkgs.bun}/bin/bun --no-install";
  # root's HOME, so kubectl keeps its cache out of the dynamic user's state directory
  holdLock =
    verb:
    "-+${pkgs.coreutils}/bin/env HOME=/root KUBECONFIG=${cfg.kubeconfig} ${bun} ${tree}/scripts/hold-host-prod-lock.ts ${verb}";

  stackLines = lib.splitString "\n" (builtins.readFile ../../infra/Pulumi.prod.yaml);
  salt =
    lib.findFirst (lib.hasPrefix "encryptionsalt: ")
      (throw "infra/Pulumi.prod.yaml holds no encryptionsalt line")
      stackLines;

  # the scripts of the check, and each file they import: the tree has no node_modules, so they import
  # nothing else but Bun's own modules
  scripts = [
    ../../scripts/run-host-drift-check.ts
    ../../scripts/drift-check-outcome.ts
    ../../scripts/record-drift-check-outcome.ts
    ../../scripts/check-scheduled-drift.ts
    ../../scripts/retry-transient-pulumi.ts
    ../../scripts/hold-prod-lock.ts
    ../../scripts/hold-host-prod-lock.ts
    ../../scripts/run-streamed-process.ts
    ../../scripts/run-process.ts
    ../../scripts/build-missing-program-result.ts
    ../../scripts/get-exit-code.ts
    ../../scripts/exit-error.ts
    ../../scripts/with-exit-code.ts
    ../../scripts/find-json-field.ts
    ../../scripts/format-error.ts
    ../../scripts/system-clock.ts
  ];

  tree = pkgs.runCommand "drift-check-tree" { } ''
    mkdir -p $out/scripts $out/infra $out/provider/bin
    ${lib.concatMapStringsSep "\n" (path: "cp ${path} $out/scripts/${baseNameOf path}") scripts}
    cp ${../../infra/Pulumi.yaml} $out/infra/Pulumi.yaml
    printf '%s\n' ${lib.escapeShellArg salt} > $out/infra/Pulumi.prod.yaml
    ln -s ${cfg.onidelProvider}/bin/pulumi-resource-onidel $out/provider/bin/pulumi-resource-onidel
  '';
in
{
  options.services.drift-check = {
    enable = lib.mkEnableOption "the scheduled drift check of the prod stack";

    credentialsFile = lib.mkOption {
      type = lib.types.str;
      example = "/var/lib/tank-cloud/host-secrets/drift-check/credentials";
      description = ''
        The root-only file of KEY=VALUE lines that scripts/install-drift-check-credentials.ts
        writes. systemd copies it into the service's credentials at each start.
      '';
    };

    textfileDir = lib.mkOption {
      type = lib.types.str;
      default = topology.nodeExporter.textfileDir;
      description = "The directory node-exporter's textfile collector reads.";
    };

    kubeconfig = lib.mkOption {
      type = lib.types.str;
      default = "/etc/rancher/k3s/k3s.yaml";
      description = "The admin kubeconfig that root takes and releases the prod lock with.";
    };

    kubectl = lib.mkOption {
      type = lib.types.package;
      default = pkgs.kubectl;
      description = "The kubectl that takes and releases the prod lock.";
    };

    schedule = lib.mkOption {
      type = lib.types.str;
      default = "*-*-* 05:41:00 UTC";
      description = "When the timer starts the check, as a systemd calendar event.";
    };

    pulumi = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ../packages/pulumi.nix { };
      description = "The Pulumi CLI the check runs.";
    };

    impzPlugin = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ../packages/impz-pulumi-plugin.nix { };
      description = "imp's provider plugin, which the engine starts from PATH for the state's impd provider.";
    };

    onidelProvider = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ../packages/onidel-provider.nix { };
      description = "The Onidel provider that the engine starts for the state's Onidel provider.";
    };

    tree = lib.mkOption {
      type = lib.types.package;
      default = tree;
      readOnly = true;
      description = "The store tree the check runs from, exposed for the flake check.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.tmpfiles.rules = [ "d ${stagingDir} 0700 root root -" ];

    systemd.services.drift-check = {
      description = "scheduled drift check of the prod stack";
      # k3s's unit reports ready only once its API server answers, so a run that the timer starts
      # at boot waits for the API the prod lock lives in
      after = [
        "network-online.target"
        "k3s.service"
      ];
      wants = [ "network-online.target" ];
      path = [
        cfg.pulumi
        cfg.impzPlugin
        pkgs.bash
        pkgs.coreutils
        cfg.kubectl
      ];
      environment = {
        HOME = stateDir;
        PULUMI_HOME = "${stateDir}/pulumi";
        PULUMI_SKIP_UPDATE_CHECK = "true";
        RUN_HOST = config.networking.hostName;
        LOCK_STATUS_FILE = lockStatusFile;
        OUTCOME_RECORD_FILE = outcomeRecordFile;
        TEXTFILE_DIR = cfg.textfileDir;
        # Bun's transpiler cache would write under HOME on every start; the scripts are few
        BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
      };
      unitConfig.ConditionPathExists = cfg.credentialsFile;
      serviceConfig = {
        Type = "oneshot";
        ExecStartPre = holdLock "take";
        ExecStart = "${bun} ${tree}/scripts/run-host-drift-check.ts";
        ExecStopPost = [
          (holdLock "release")
          "+${pkgs.coreutils}/bin/env STAGING_DIR=${stagingDir} ${bun} ${tree}/scripts/record-drift-check-outcome.ts"
        ];
        LoadCredential = [ "drift-check:${cfg.credentialsFile}" ];
        # only the main process gets the stop signal and passes it on: a second SIGTERM would make
        # pulumi quit at once
        KillMode = "mixed";
        # the wait for the prod lock, up to 6300 s, and the check, up to 2700 s, with room to spare
        TimeoutStartSec = "3h";
        DynamicUser = true;
        StateDirectory = "drift-check";
        StateDirectoryMode = "0700";
        RuntimeDirectory = "drift-check";
        ExecPaths = [ "/var/lib/private/drift-check" ];
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        CapabilityBoundingSet = "";
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
        ];
      };
    };

    systemd.timers.drift-check = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = cfg.schedule;
        # a run that the host missed while it was down starts at the next boot
        Persistent = true;
        AccuracySec = "1min";
      };
    };
  };
}
