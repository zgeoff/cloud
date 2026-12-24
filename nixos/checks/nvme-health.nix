# Checks services.nvme-health: the units the module generates, and the writer script run in the
# build sandbox against a class directory and a stand-in smartctl that each case writes, since the
# sandbox has no drive. The stand-in prints the case's report for the drive it is given and exits
# with the case's status. The report's fields and the exit bits come from smartctl 7.5 on geoffcloud
# (24 December 2026) and smartctl(8). Each case runs on its own, in a fresh directory, as a bun test.
# Run: bun run test:nixos nvme-health
{ nixpkgs, imp }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  testUtilsCheck = import ./test-utils-check.nix { inherit pkgs imp; };
  buildRunCasesCommand = import ./test-utils/build-run-cases-command.nix { inherit pkgs; };
  renderCases = import ./test-utils/render-cases.nix { inherit lib; };
  buildModuleSystem = import ./test-utils/build-module-system.nix { inherit pkgs; };

  buildConfig =
    enable:
    (buildModuleSystem ../modules/nvme-health.nix {
      services.nvme-health = {
        inherit enable;
        driveCount = 2;
      };
    }).config;
  writer = "${(buildConfig true).services.nvme-health.package}/bin/nvme-health";

  # any call but the writer's own fails, so a changed argument shows
  stubSmartctl = lib.getExe (
    pkgs.writeShellApplication {
      name = "stub-smartctl";
      text = ''
        if [ "$#" != 4 ] || [ "$1 $2 $3" != "--json --info --attributes" ]; then
          echo "unexpected: $*" >&2
          exit 97
        fi
        drive=$(basename "$4")
        cat "reports/$drive.json"
        exit "$(cat "reports/$drive.status")"
      '';
    }
  );
  buildReport =
    serial: log:
    builtins.toJSON {
      serial_number = serial;
      nvme_smart_health_information_log = log;
    };
  runWriter = ''
    status=0
    env -i PATH="$PATH" HOME="$PWD/home" TMPDIR="$PWD/tmp" SMARTCTL=${stubSmartctl} \
      NVME_CLASS_DIR="$PWD/class" TEXTFILE_DIR=out DRIVE_COUNT=2 ${writer} > stdout 2> stderr || status=$?
  '';

  cases = [
    {
      title = "it reads the drives each hour as root, with no device but the drives";
      script =
        let
          config = buildConfig true;
          service = config.systemd.services.nvme-health;
          timer = config.systemd.timers.nvme-health;
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            service = {
              Type = "oneshot";
              ExecStart = writer;
              TimeoutStartSec = "2min";
              NoNewPrivileges = true;
              CapabilityBoundingSet = "CAP_SYS_ADMIN CAP_DAC_OVERRIDE";
              DevicePolicy = "closed";
              DeviceAllow = [ "char-nvme r" ];
              ProtectSystem = "strict";
              ProtectHome = true;
              PrivateTmp = true;
              PrivateNetwork = true;
              TemporaryFileSystem = "/var/lib:ro";
              BindPaths = [ "/var/lib/node-exporter/textfile" ];
              SystemCallFilter = "~@mount";
              RestrictNamespaces = true;
            };
            textfileDir = "/var/lib/node-exporter/textfile";
            driveCount = "2";
            timer = {
              wantedBy = [ "timers.target" ];
              timerConfig = {
                OnBootSec = "5min";
                OnUnitActiveSec = "1h";
              };
            };
          }}
          EOF
          jq -S . > actual <<'EOF'
          ${builtins.toJSON {
            service = service.serviceConfig;
            textfileDir = service.environment.TEXTFILE_DIR;
            driveCount = service.environment.DRIVE_COUNT;
            timer = { inherit (timer) wantedBy timerConfig; };
          }}
          EOF
          diff -u expected actual
        '';
    }
    {
      title = "it adds no unit when it is off";
      script = ''
        assert_equal ${lib.boolToString ((buildConfig false).systemd.services ? nvme-health)} false
        assert_equal ${lib.boolToString ((buildConfig false).systemd.timers ? nvme-health)} false
      '';
    }
    {
      title = "it writes the health of each drive under its serial, a drive that smartctl reports as failing included";
      script = ''
        mkdir -p home tmp out reports class/nvme0 class/nvme1
        printf %s ${
          lib.escapeShellArg (
            buildReport "DRIVE-A" {
              critical_warning = 0;
              available_spare = 100;
              percentage_used = 48;
              media_errors = 0;
            }
          )
        } > reports/nvme0.json
        echo 0 > reports/nvme0.status
        printf %s ${
          lib.escapeShellArg (
            buildReport "DRIVE-B" {
              critical_warning = 4;
              available_spare = 7;
              percentage_used = 104;
              media_errors = 12;
            }
          )
        } > reports/nvme1.json
        # bit 3: the drive says that it is failing
        echo 8 > reports/nvme1.status

        before=$(date +%s)
        ${runWriter}
        after=$(date +%s)

        assert_equal "$status" 0
        diff -u /dev/null stdout
        diff -u /dev/null stderr
        # the textfile directory
        assert_equal "$(ls -A out)" nvme_health.prom
        # the file's mode
        assert_equal "$(stat -c %a out/nvme_health.prom)" 644
        stamp=$(sed -n 's/^nvme_health_last_check_timestamp_seconds //p' out/nvme_health.prom)
        assert_within "$before" "$stamp" "$after"
        sed "s/^nvme_health_last_check_timestamp_seconds $stamp\$/nvme_health_last_check_timestamp_seconds STAMP/" \
          out/nvme_health.prom > actual
        cat > expected <<'EOF'
        # HELP nvme_health_life_used_ratio The share of its rated life that the drive has used. It can pass 1.
        # TYPE nvme_health_life_used_ratio gauge
        nvme_health_life_used_ratio{serial="DRIVE-A"} 0.48
        nvme_health_life_used_ratio{serial="DRIVE-B"} 1.04
        # HELP nvme_health_available_spare_ratio The share of its spare blocks that the drive has left.
        # TYPE nvme_health_available_spare_ratio gauge
        nvme_health_available_spare_ratio{serial="DRIVE-A"} 1
        nvme_health_available_spare_ratio{serial="DRIVE-B"} 0.07
        # HELP nvme_health_critical_warning The bits of the drive that report a critical warning, 0 for none.
        # TYPE nvme_health_critical_warning gauge
        nvme_health_critical_warning{serial="DRIVE-A"} 0
        nvme_health_critical_warning{serial="DRIVE-B"} 4
        # HELP nvme_health_media_errors_total Times the drive found data that it could not correct.
        # TYPE nvme_health_media_errors_total counter
        nvme_health_media_errors_total{serial="DRIVE-A"} 0
        nvme_health_media_errors_total{serial="DRIVE-B"} 12
        # HELP nvme_health_last_check_timestamp_seconds When every drive was last read.
        # TYPE nvme_health_last_check_timestamp_seconds gauge
        nvme_health_last_check_timestamp_seconds STAMP
        EOF
        diff -u expected actual
      '';
    }
    {
      title = "it fails and leaves the last file when smartctl cannot open a drive";
      script = ''
        mkdir -p home tmp out reports class/nvme0
        echo '{}' > reports/nvme0.json
        echo 2 > reports/nvme0.status
        echo previous > out/nvme_health.prom

        ${runWriter}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "nvme-health: smartctl could not read /dev/nvme0, exit 2"
        assert_equal "$(ls -A out)" nvme_health.prom
        assert_equal "$(cat out/nvme_health.prom)" previous
      '';
    }
    {
      title = "it fails and leaves the last file when a report lacks a health field";
      script = ''
        mkdir -p home tmp out reports class/nvme0 class/nvme1
        printf %s ${
          lib.escapeShellArg (
            buildReport "DRIVE-A" {
              critical_warning = 0;
              available_spare = 100;
              percentage_used = 48;
            }
          )
        } | tee reports/nvme0.json > reports/nvme1.json
        echo 0 | tee reports/nvme0.status > reports/nvme1.status
        echo previous > out/nvme_health.prom

        ${runWriter}

        # jq's status for an error in its program
        assert_equal "$status" 5
        assert_equal "$(ls -A out)" nvme_health.prom
        assert_equal "$(cat out/nvme_health.prom)" previous
      '';
    }
    {
      title = "it fails and leaves the last file when one of the drives is gone, though the other answers";
      script = ''
        mkdir -p home tmp out reports class/nvme1
        printf %s ${
          lib.escapeShellArg (
            buildReport "DRIVE-B" {
              critical_warning = 0;
              available_spare = 100;
              percentage_used = 48;
              media_errors = 0;
            }
          )
        } > reports/nvme1.json
        echo 0 > reports/nvme1.status
        echo previous > out/nvme_health.prom

        ${runWriter}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "nvme-health: found 1 of 2 NVMe drives"
        assert_equal "$(cat out/nvme_health.prom)" previous
      '';
    }
  ];
in
pkgs.runCommand "nvme-health-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.diffutils
      pkgs.gnugrep
      pkgs.gnused
      pkgs.jq
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    # fixed, so the modes the cases assert do not depend on the builder's umask
    umask 022
    ${buildRunCasesCommand "nvme-health" (renderCases cases)}
    touch $out
  ''
