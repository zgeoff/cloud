# Checks services.drift-check: the units the module generates, the store tree the check runs
# from, and the Pulumi CLI it ships, run in the build sandbox. scripts/run-host-drift-check.test.ts
# tests the scripts themselves, and checks/drift-check-vm.nix runs the unit on a booted VM. Each
# case runs on its own, in a fresh directory, as a bun test.
# Run: bun run test:nixos drift-check
{ nixpkgs, imp }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  testUtilsCheck = import ./test-utils-check.nix { inherit pkgs imp; };
  buildRunCasesCommand = import ./test-utils/build-run-cases-command.nix { inherit pkgs; };
  renderCases = import ./test-utils/render-cases.nix { inherit lib; };
  buildModuleSystem = import ./test-utils/build-module-system.nix { inherit pkgs; };

  config =
    (buildModuleSystem ../modules/drift-check.nix {
      networking.hostName = "drift-host";
      services.drift-check = {
        enable = true;
        credentialsFile = "/var/lib/secrets/drift-check/credentials";
      };
    }).config;
  cfg = config.services.drift-check;

  cases = [
    {
      title = "it checks every day as a dynamic user with its credentials file and the tree, once that file exists, holding the prod lock as root around the check";
      script =
        let
          service = config.systemd.services.drift-check;
          timer = config.systemd.timers.drift-check;
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            service = {
              description = "scheduled drift check of the prod stack";
              wantedBy = [ ];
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
                pkgs.kubectl
                # the path NixOS appends to every service's
                pkgs.coreutils
                pkgs.findutils
                pkgs.gnugrep
                pkgs.gnused
                config.systemd.package
              ];
              environment = {
                HOME = "/var/lib/drift-check";
                PULUMI_HOME = "/var/lib/drift-check/pulumi";
                PULUMI_SKIP_UPDATE_CHECK = "true";
                RUN_HOST = "drift-host";
                LOCK_STATUS_FILE = "/run/drift-check/lock-status";
                OUTCOME_RECORD_FILE = "/run/drift-check/outcome";
                TEXTFILE_DIR = "/var/lib/node-exporter/textfile";
                BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
              };
              # NixOS renders the description, after and wants into unitConfig too
              unitConfig = {
                ConditionPathExists = "/var/lib/secrets/drift-check/credentials";
                Description = "scheduled drift check of the prod stack";
                After = "network-online.target k3s.service";
                Wants = "network-online.target";
              };
              serviceConfig = {
                Type = "oneshot";
                ExecStartPre = "-+${pkgs.coreutils}/bin/env HOME=/root KUBECONFIG=/etc/rancher/k3s/k3s.yaml ${pkgs.bun}/bin/bun --no-install ${cfg.tree}/scripts/hold-host-prod-lock.ts take";
                ExecStart = "${pkgs.bun}/bin/bun --no-install ${cfg.tree}/scripts/run-host-drift-check.ts";
                ExecStopPost = [
                  "-+${pkgs.coreutils}/bin/env HOME=/root KUBECONFIG=/etc/rancher/k3s/k3s.yaml ${pkgs.bun}/bin/bun --no-install ${cfg.tree}/scripts/hold-host-prod-lock.ts release"
                  "+${pkgs.coreutils}/bin/env STAGING_DIR=/var/lib/drift-check-record ${pkgs.bun}/bin/bun --no-install ${cfg.tree}/scripts/record-drift-check-outcome.ts"
                ];
                LoadCredential = [ "drift-check:/var/lib/secrets/drift-check/credentials" ];
                KillMode = "mixed";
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
            timer = {
              wantedBy = [ "timers.target" ];
              timerConfig = {
                OnCalendar = "*-*-* 05:41:00 UTC";
                Persistent = true;
                AccuracySec = "1min";
              };
            };
          }}
          EOF

          # NixOS adds PATH to every service's environment
          jq -S . > actual <<'EOF'
          ${builtins.toJSON {
            service = {
              inherit (service)
                description
                wantedBy
                after
                wants
                path
                unitConfig
                serviceConfig
                ;
              environment = removeAttrs service.environment [ "PATH" ];
            };
            timer = {
              inherit (timer) wantedBy timerConfig;
            };
          }}
          EOF

          diff -u expected actual
        '';
    }
    {
      title = "it adds no unit when it is off";
      script =
        let
          off = (buildModuleSystem ../modules/drift-check.nix { }).config;
        in
        ''
          # a drift-check service
          assert_equal ${lib.boolToString (off.systemd.services ? drift-check)} false
          # a drift-check timer
          assert_equal ${lib.boolToString (off.systemd.timers ? drift-check)} false
        '';
    }
    {
      title = "it runs from a tree of the repo scripts, the project file, a stack file of only the salt and the provider";
      script = ''
        (cd ${cfg.tree} && find . | LC_ALL=C sort) > listing
        diff -u ${pkgs.writeText "listing" ''
          .
          ./infra
          ./infra/Pulumi.prod.yaml
          ./infra/Pulumi.yaml
          ./provider
          ./provider/bin
          ./provider/bin/pulumi-resource-onidel
          ./scripts
          ./scripts/build-missing-program-result.ts
          ./scripts/check-scheduled-drift.ts
          ./scripts/drift-check-outcome.ts
          ./scripts/exit-error.ts
          ./scripts/find-json-field.ts
          ./scripts/format-error.ts
          ./scripts/get-exit-code.ts
          ./scripts/hold-host-prod-lock.ts
          ./scripts/hold-prod-lock.ts
          ./scripts/record-drift-check-outcome.ts
          ./scripts/retry-transient-pulumi.ts
          ./scripts/run-host-drift-check.ts
          ./scripts/run-process.ts
          ./scripts/run-streamed-process.ts
          ./scripts/system-clock.ts
          ./scripts/with-exit-code.ts
        ''} listing
        diff -u ${../../scripts/build-missing-program-result.ts} ${cfg.tree}/scripts/build-missing-program-result.ts
        diff -u ${../../scripts/check-scheduled-drift.ts} ${cfg.tree}/scripts/check-scheduled-drift.ts
        diff -u ${../../scripts/drift-check-outcome.ts} ${cfg.tree}/scripts/drift-check-outcome.ts
        diff -u ${../../scripts/record-drift-check-outcome.ts} ${cfg.tree}/scripts/record-drift-check-outcome.ts
        diff -u ${../../scripts/exit-error.ts} ${cfg.tree}/scripts/exit-error.ts
        diff -u ${../../scripts/find-json-field.ts} ${cfg.tree}/scripts/find-json-field.ts
        diff -u ${../../scripts/format-error.ts} ${cfg.tree}/scripts/format-error.ts
        diff -u ${../../scripts/get-exit-code.ts} ${cfg.tree}/scripts/get-exit-code.ts
        diff -u ${../../scripts/hold-host-prod-lock.ts} ${cfg.tree}/scripts/hold-host-prod-lock.ts
        diff -u ${../../scripts/hold-prod-lock.ts} ${cfg.tree}/scripts/hold-prod-lock.ts
        diff -u ${../../scripts/retry-transient-pulumi.ts} ${cfg.tree}/scripts/retry-transient-pulumi.ts
        diff -u ${../../scripts/run-host-drift-check.ts} ${cfg.tree}/scripts/run-host-drift-check.ts
        diff -u ${../../scripts/run-process.ts} ${cfg.tree}/scripts/run-process.ts
        diff -u ${../../scripts/run-streamed-process.ts} ${cfg.tree}/scripts/run-streamed-process.ts
        diff -u ${../../scripts/system-clock.ts} ${cfg.tree}/scripts/system-clock.ts
        diff -u ${../../scripts/with-exit-code.ts} ${cfg.tree}/scripts/with-exit-code.ts
        diff -u ${../../infra/Pulumi.yaml} ${cfg.tree}/infra/Pulumi.yaml
        grep '^encryptionsalt: ' ${../../infra/Pulumi.prod.yaml} > salt
        diff -u salt ${cfg.tree}/infra/Pulumi.prod.yaml
        assert_equal "$(readlink ${cfg.tree}/provider/bin/pulumi-resource-onidel)" ${cfg.onidelProvider}/bin/pulumi-resource-onidel
        test -x ${cfg.onidelProvider}/bin/pulumi-resource-onidel
      '';
    }
    {
      title = "it ships a Pulumi CLI that runs in the sandbox, with the Bun language host and the Node.js host it runs beside it";
      script = ''
        mkdir home
        HOME="$PWD/home" PULUMI_HOME="$PWD/home/.pulumi" PULUMI_SKIP_UPDATE_CHECK=true \
          ${cfg.pulumi}/bin/pulumi version > version
        assert_equal "$(cat version)" v3.268.0
        test -x ${cfg.pulumi}/bin/pulumi-language-bun
        test -x ${cfg.pulumi}/bin/pulumi-language-nodejs
      '';
    }
    {
      title = "it ships the imp provider plugin, which starts in the sandbox and prints its port";
      script = ''
        timeout 10 ${cfg.impzPlugin}/bin/pulumi-resource-impz < /dev/null > port || true
        line=$(head -n 1 port)
        if ! [[ "$line" =~ ^[0-9]+$ ]]; then
          echo "the plugin printed no port: $line" >&2
          exit 1
        fi
      '';
    }
    {
      title = "it pins the imp provider plugin to the release that infra pins for the imp Pulumi package";
      script = ''
        assert_equal ${cfg.impzPlugin.version} ${
          (builtins.fromJSON (builtins.readFile ../../infra/package.json)).dependencies."@impz/pulumi"
        }
      '';
    }
  ];
in
pkgs.runCommand "drift-check-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.diffutils
      pkgs.findutils
      pkgs.gnugrep
      pkgs.jq
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    # fixed, so the modes the cases assert do not depend on the builder's umask
    umask 022
    ${buildRunCasesCommand "drift-check" (renderCases cases)}
    touch $out
  ''
