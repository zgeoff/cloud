# Checks services.host-state-backup: the unit and timer the module generates through
# services.restic.backups, and its script run in the build sandbox on databases that each case
# makes with the real sqlite3. checks/host-state-backup-vm.nix runs the unit itself on a booted VM.
# Each case runs on its own, in a fresh directory, as a bun test.
# Run: bun run test:nixos host-state-backup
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
    (buildModuleSystem ../modules/host-state-backup.nix {
      services.host-state-backup = {
        inherit enable;
        secretsDirectory = "/run/fixture/secrets";
        databases = {
          orders = "/var/lib/orders/orders.db";
          seeds = "/var/lib/volumes/*_garden_seeds/seeds.db";
        };
        jsonDirectories.settings = "/var/lib/settings";
      };
    }).config;
  script = "${(buildConfig true).services.host-state-backup.package}/bin/host-state-backup";

  # runs the script's stage step with STAGE_DIR at ./stage, leaving its status, stdout and stderr
  runStage = sources: ''
    status=0
    env -i PATH="$PATH" HOME="$PWD" STAGE_DIR="$PWD/stage" \
      ${script} stage ${sources} > stdout 2> stderr || status=$?
  '';

  cases = [
    {
      title = "it runs restic as root at 03:30 Melbourne time, once the three secret files exist";
      script =
        let
          config = buildConfig true;
          service = config.systemd.services.restic-backups-host-state;
          timer = config.systemd.timers.restic-backups-host-state;
          restic = "${pkgs.restic}/bin/restic";
          # the PATH NixOS gives each service, behind the openssh that the restic module adds
          path = [
            pkgs.openssh
            pkgs.coreutils
            pkgs.findutils
            pkgs.gnugrep
            pkgs.gnused
            config.systemd.package
          ];
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            description = "";
            restartTriggers = [ ];
            serviceConfig = {
              Type = "oneshot";
              User = "root";
              ExecStartPre = [ "restic-backups-host-state-pre-start" ];
              ExecStart = [
                "${restic} backup --files-from=/run/restic-backups-host-state/includes"
                "${restic} unlock"
                "${restic} forget --prune --keep-daily 7 --keep-weekly 4 --group-by paths"
              ];
              ExecStartPost = "${script} record";
              ExecStopPost = "restic-backups-host-state-post-stop";
              EnvironmentFile = "/run/fixture/secrets/env";
              RuntimeDirectory = "restic-backups-host-state";
              RuntimeDirectoryMode = "0700";
              CacheDirectory = "restic-backups-host-state";
              CacheDirectoryMode = "0700";
              PrivateTmp = true;
            };
            preStart = ''
              /nix/store/HASH-backupPrepareCommand

              ${restic} cat config > /dev/null || ${restic} init

              cat /nix/store/HASH-staticPaths >> /run/restic-backups-host-state/includes

            ''
            + "\n";
            postStop = "\nrm -f /run/restic-backups-host-state/includes\n\n";
            unitConfig = {
              After = "network-online.target";
              Wants = "network-online.target";
              ConditionPathExists = [
                "/run/fixture/secrets/repository"
                "/run/fixture/secrets/password"
                "/run/fixture/secrets/env"
              ];
            };
            environment = {
              PATH = "${lib.makeBinPath path}:${lib.makeSearchPathOutput "bin" "sbin" path}";
              RESTIC_CACHE_DIR = "/var/cache/restic-backups-host-state";
              RESTIC_PASSWORD_FILE = "/run/fixture/secrets/password";
              RESTIC_REPOSITORY = null;
              RESTIC_REPOSITORY_FILE = "/run/fixture/secrets/repository";
              TEXTFILE_DIR = "/var/lib/node-exporter/textfile";
            };
            timer = {
              description = "";
              wantedBy = [ "timers.target" ];
              timerConfig = {
                OnCalendar = "*-*-* 03:30:00 Australia/Melbourne";
                Persistent = true;
              };
            };
          }}
          EOF
          # the hooks' own files are named after their text, which preStart and postStop give
          sed -E 's#/nix/store/[a-z0-9]{32}-(backupPrepareCommand|staticPaths)#/nix/store/HASH-\1#g' > actual.raw <<'EOF'
          ${builtins.toJSON {
            inherit (service)
              description
              restartTriggers
              preStart
              postStop
              unitConfig
              environment
              ;
            serviceConfig = service.serviceConfig // {
              ExecStartPre = map baseNameOf service.serviceConfig.ExecStartPre;
              ExecStopPost = baseNameOf service.serviceConfig.ExecStopPost;
            };
            timer = { inherit (timer) description wantedBy timerConfig; };
          }}
          EOF
          jq -S . actual.raw > actual
          diff -u expected actual
          # the hooks run the bodies compared above, after the shebang and set -e lines that NixOS adds
          tail -n +3 ${lib.head service.serviceConfig.ExecStartPre} > pre-start
          diff -uB ${pkgs.writeText "pre-start" service.preStart} pre-start
          tail -n +3 ${service.serviceConfig.ExecStopPost} > post-stop
          diff -uB ${pkgs.writeText "post-stop" service.postStop} post-stop
        '';
    }
    {
      title = "it stages the sources before restic, and creates the repository on the first run";
      script =
        let
          preStart = pkgs.writeText "pre-start" (buildConfig true)
          .systemd.services.restic-backups-host-state.preStart;
          backup = (buildConfig true).services.restic.backups.host-state;
        in
        ''
          assert_equal ${lib.escapeShellArg backup.backupPrepareCommand} \
            ${lib.escapeShellArg "STAGE_DIR=/run/restic-backups-host-state/state ${script} stage 'database:orders=/var/lib/orders/orders.db' 'database:seeds=/var/lib/volumes/*_garden_seeds/seeds.db' 'json:settings=/var/lib/settings'"}
          assert_equal "${lib.concatStringsSep " " backup.paths}" /run/restic-backups-host-state/state
          grep -q -- 'backupPrepareCommand$' ${preStart}
          grep -q -- 'restic cat config > /dev/null || .*/restic init$' ${preStart}
        '';
    }
    {
      title = "it adds no unit when it is off";
      script = ''
        assert_equal ${
          lib.boolToString ((buildConfig false).systemd.services ? restic-backups-host-state)
        } false
        assert_equal ${
          lib.boolToString ((buildConfig false).systemd.timers ? restic-backups-host-state)
        } false
      '';
    }
    {
      title = "it copies each database and json file, readable by root alone, and nothing of an older run";
      script = ''
        mkdir -p orders volumes/pvc-1_garden_seeds settings stage/older
        sqlite3 orders/orders.db "PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES ('a pear');" > /dev/null
        sqlite3 volumes/pvc-1_garden_seeds/seeds.db "CREATE TABLE t(x); INSERT INTO t VALUES ('a bean');"
        echo '{"a":1}' > settings/store.json
        echo 'half written' > settings/store.json.part

        ${runStage ''"database:orders=$PWD/orders/orders.db" "database:seeds=$PWD/volumes/*_garden_seeds/seeds.db" "json:settings=$PWD/settings"''}

        assert_equal "$status" 0
        diff -u /dev/null stdout
        diff -u /dev/null stderr
        assert_equal "$(cd stage && find . -printf '%M %p\n' | sort -k2)" "drwx------ .
        drwx------ ./orders
        -rw------- ./orders/orders.db
        drwx------ ./seeds
        -rw------- ./seeds/seeds.db
        drwx------ ./settings
        -rw------- ./settings/store.json"
        assert_equal "$(sqlite3 stage/orders/orders.db 'SELECT x FROM t')" "a pear"
        assert_equal "$(sqlite3 stage/seeds/seeds.db 'SELECT x FROM t')" "a bean"
        assert_equal "$(cat stage/settings/store.json)" '{"a":1}'
      '';
    }
    {
      title = "it fails on a database that is not there, and makes none in its place";
      script = ''
        mkdir orders

        ${runStage ''"database:orders=$PWD/orders/orders.db"''}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "host-state-backup: orders: no database at $PWD/orders/orders.db"
        assert_equal "$(ls -A orders)" ""
      '';
    }
    {
      title = "it fails when no folder matches the pattern of a database";
      script = ''
        mkdir volumes

        ${runStage ''"database:seeds=$PWD/volumes/*_garden_seeds/seeds.db"''}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "host-state-backup: seeds: $PWD/volumes/*_garden_seeds matches 0 folders, not one"
      '';
    }
    {
      title = "it fails when two folders match the pattern of a database";
      script = ''
        mkdir -p volumes/pvc-1_garden_seeds volumes/pvc-2_garden_seeds
        sqlite3 volumes/pvc-1_garden_seeds/seeds.db 'CREATE TABLE t(x)'
        sqlite3 volumes/pvc-2_garden_seeds/seeds.db 'CREATE TABLE t(x)'

        ${runStage ''"database:seeds=$PWD/volumes/*_garden_seeds/seeds.db"''}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "host-state-backup: seeds: $PWD/volumes/*_garden_seeds matches 2 folders, not one"
      '';
    }
    {
      title = "it fails on a file that is not a database";
      script = ''
        echo 'a shopping list, not a database' > orders.db

        ${runStage ''"database:orders=$PWD/orders.db"''}

        assert_equal "$status" 1
        assert_equal "$(tail -n 1 stderr)" "host-state-backup: orders: cannot copy $PWD/orders.db"
      '';
    }
    {
      # the index is redefined over another column, so its entries no longer match the table
      title = "it fails on a database whose copy does not pass the integrity check";
      script = ''
        sqlite3 orders.db '.dbconfig defensive off' \
          "CREATE TABLE t(a, b); INSERT INTO t VALUES (1, 2); CREATE INDEX i ON t(a);" \
          "PRAGMA writable_schema=ON; UPDATE sqlite_schema SET sql='CREATE INDEX i ON t(b)' WHERE name='i';" > /dev/null

        ${runStage ''"database:orders=$PWD/orders.db"''}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "host-state-backup: orders: the copy of $PWD/orders.db fails its integrity check: row 1 missing from index i"
      '';
    }
    {
      title = "it fails on a json folder that is not there";
      script = ''
        ${runStage ''"json:settings=$PWD/settings"''}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "host-state-backup: settings: no folder at $PWD/settings"
      '';
    }
    {
      title = "it fails on a json folder with no json file";
      script = ''
        mkdir settings

        ${runStage ''"json:settings=$PWD/settings"''}

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "host-state-backup: settings: no *.json file in $PWD/settings"
      '';
    }
    {
      title = "it records the time of a success as a metric that node-exporter can read";
      script = ''
        mkdir out

        before=$(date +%s)
        env -i PATH="$PATH" TEXTFILE_DIR="$PWD/out" ${script} record
        after=$(date +%s)

        assert_equal "$(ls -A out)" host_state_backup.prom
        assert_equal "$(stat -c %a out/host_state_backup.prom)" 644
        stamp=$(sed -n 's/^host_state_backup_last_success_timestamp_seconds //p' out/host_state_backup.prom)
        assert_within "$before" "$stamp" "$after"
        sed "s/ $stamp\$/ STAMP/" out/host_state_backup.prom > actual
        cat > expected <<'EOF'
        # HELP host_state_backup_last_success_timestamp_seconds When the host state was last backed up.
        # TYPE host_state_backup_last_success_timestamp_seconds gauge
        host_state_backup_last_success_timestamp_seconds STAMP
        EOF
        diff -u expected actual
      '';
    }
  ];
in
pkgs.runCommand "host-state-backup-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.diffutils
      pkgs.findutils
      pkgs.gnugrep
      pkgs.gnused
      pkgs.jq
      pkgs.sqlite
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    ${buildRunCasesCommand "host-state-backup" (renderCases cases)}
    touch $out
  ''
