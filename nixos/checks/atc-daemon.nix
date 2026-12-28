# Evaluates services.atc-daemon apart from any host's config, with the pinned atc release, and
# checks the service, the config.json it links and the module's assertions; one case reads the
# config.json that geoffcloud's own config links instead. Each other case evaluates its own config
# through test-utils/build-module-system.nix, most as buildDaemonSystem's valid config with the
# options the case sets. Each runs on its own, in a fresh directory, as a bun test, which reports each case and fails the check when any case fails.
# No case starts atc, so a token file that atc refuses at start passes here: atc-daemon-vm starts
# the daemon as the host does.
# Run: bun run test:nixos atc-daemon
{
  nixpkgs,
  imp,
  geoffcloud,
}:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  testUtilsCheck = import ./test-utils-check.nix { inherit pkgs imp; };
  buildRunCasesCommand = import ./test-utils/build-run-cases-command.nix { inherit pkgs; };
  renderCases = import ./test-utils/render-cases.nix { inherit lib; };
  buildModuleSystem = import ./test-utils/build-module-system.nix { inherit pkgs; };
  collectFailedAssertions = import ./test-utils/collect-failed-assertions.nix;

  topology = import ../topology.nix;
  atc = pkgs.callPackage ../packages/atc.nix { };
  # the first of a service's ExecStartPre: the script that links config.json
  linkScriptOf = service: builtins.head service.serviceConfig.ExecStartPre;
  # The runtime every database case needs: a database whose migrations are the names given to
  # migrate, the variables the tool reads, and the tool's script with a systemctl that records its
  # calls. atc-daemon-vm runs the packaged tool.
  setupDatabase = ''
    export PATH="${lib.makeBinPath [ pkgs.sqlite ]}:$PWD/bin:$PATH"
    mkdir bin state
    printf '#!%s\necho "systemctl $*"\n' "$BASH" > bin/systemctl
    chmod +x bin/systemctl
    export STATE_DIR="$PWD/state" COPIES_DIR="$PWD/copies" KEEP=3
    migrate() {
      sqlite3 state/atc.db "create table if not exists kysely_migration (name text)"
      sqlite3 state/atc.db "insert into kysely_migration values ('$1')"
    }
    read_migrations() { sqlite3 "$1/atc.db" 'select name from kysely_migration' | paste -sd ' '; }
    run_tool() { VERSION="''${VERSION:-1.0.0}" bash -euo pipefail ${../modules/atc-daemon-database.sh} "$@"; }
    save() { VERSION="$1" run_tool save; }
    list_copies() { ls copies | sed 's/^[0-9TZ]*-//' | paste -sd ' '; }
    # gives the copy that save just made the time given, so a case can order its copies
    date_copy() { mv copies/*-before-"$1" "copies/$2-before-$1"; }
  '';
  # replaces the store paths of the link, staging and database scripts with LINK, STAGE and DATABASE
  maskScripts = "sed -E 's|/nix/store/[a-z0-9]{32}-atc-daemon-link-config|LINK|; s|/nix/store/[a-z0-9]{32}-atc-daemon-stage-gateway-token|STAGE|; s|/nix/store/[a-z0-9]{32}-atc-daemon-database/bin/atc-daemon-database|DATABASE|'";
  # the module's system for a valid services.atc-daemon: one target, granted to one principal and
  # named as the default; a case passes, as <options>, each option its scenario sets
  buildDaemonSystem =
    options:
    buildModuleSystem ../modules/atc-daemon.nix {
      services.atc-daemon = {
        enable = true;
        package = atc;
        listen = "100.64.0.1:8415";
        tokenFile = "/run/fixture/gateway-token";
        impTokenFile = "/run/fixture/imp-token";
        targets.geoffcloud = {
          provider = "imp";
          url = "http://127.0.0.1:7070";
          tokenFile = "/run/credentials/atc-daemon.service/imp-token";
          impPrefix = "harness-";
        };
        defaultTarget = "geoffcloud";
        principals.fixture-client.targets = [ "geoffcloud" ];
      }
      // options;
    };

  cases = [
    {
      title = "it runs atc daemon on the listen address with both tokens as credentials and the gateway token staged in its runtime directory, hardened, restarting when config.json changes";
      script =
        let
          service = (buildDaemonSystem { }).config.systemd.services.atc-daemon;
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            description = "atc daemon";
            wantedBy = [ "multi-user.target" ];
            after = [
              "network-online.target"
              "tailscaled.service"
            ];
            wants = [ "network-online.target" ];
            # the config.json the link script links
            restartTriggers = [ "CONFIG" ];
            environment = {
              HOME = "/var/lib/atc-daemon";
              XDG_RUNTIME_DIR = "/run/atc-daemon";
            };
            serviceConfig = {
              ExecStartPre = [
                "LINK"
                "STAGE"
                "DATABASE save"
              ];
              ExecStart = "${atc}/bin/atc daemon --listen 100.64.0.1:8415 --token-file /run/atc-daemon/gateway-token";
              User = "atc";
              Group = "atc";
              StateDirectory = "atc-daemon";
              StateDirectoryMode = "0700";
              RuntimeDirectory = "atc-daemon";
              RuntimeDirectoryMode = "0700";
              BindReadOnlyPaths = [ "${pkgs.glibc}/lib/ld-linux-x86-64.so.2:/lib64/ld-linux-x86-64.so.2" ];
              LoadCredential = [
                "gateway-token:/run/fixture/gateway-token"
                "imp-token:/run/fixture/imp-token"
              ];
              Restart = "on-failure";
              RestartSec = 5;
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
          }}
          EOF

          config=$(sed -n 's|^ln -sfn \(/nix/store/[a-z0-9]\{32\}-atc-daemon-config\.json\) .*$|\1|p' ${linkScriptOf service})
          # NixOS adds PATH to every service's environment; ExecStartPre holds the link and staging
          # scripts and the database tool, store paths the module builds: case "it links a
          # config.json ..." checks the first, atc-daemon-vm runs the second, and the "it saves"
          # cases run the third
          jq -S . <<'EOF' | sed "s|$config|CONFIG|g" | ${maskScripts} > actual
          ${builtins.toJSON {
            inherit (service)
              description
              wantedBy
              after
              wants
              restartTriggers
              ;
            environment = removeAttrs service.environment [ "PATH" ];
            inherit (service) serviceConfig;
          }}
          EOF

          diff -u expected actual
        '';
    }
    {
      title = "it saves the database and its WAL before the first start of a version";
      script = ''
        ${setupDatabase}
        migrate 001_base
        echo fixture-wal > state/atc.db-wal

        save 1.0.0 > stdout

        copy=$(echo copies/*-before-1.0.0)
        assert_equal "$(cat stdout)" "atc-daemon-database: saved $PWD/$copy"
        assert_equal "$(ls "$copy" | paste -sd ' ')" "atc.db atc.db-wal last-version"
        cmp state/atc.db "$copy/atc.db"
        cmp state/atc.db-wal "$copy/atc.db-wal"
        assert_equal "$(cat copies/last-version)" 1.0.0
      '';
    }
    {
      title = "it saves no second copy when the same version starts again";
      script = ''
        ${setupDatabase}
        migrate 001_base
        save 1.0.0
        migrate 002_later

        save 1.0.0 > stdout

        assert_equal "$(cat stdout)" ""
        assert_equal "$(list_copies)" "before-1.0.0 last-version"
      '';
    }
    {
      title = "it saves no copy on a host with no database yet";
      script = ''
        ${setupDatabase}
        save 1.0.0

        assert_equal "$(list_copies)" last-version
      '';
    }
    {
      title = "it saves a fourth copy in place of the oldest";
      script = ''
        ${setupDatabase}
        migrate 001_base
        mkdir -p copies/20260101T000000Z-before-0.1.0 copies/20260102T000000Z-before-0.2.0
        mkdir copies/20260103T000000Z-before-0.3.0

        save 1.0.0

        assert_equal "$(list_copies)" "before-0.2.0 before-0.3.0 before-1.0.0 last-version"
      '';
    }
    {
      title = "it fails and leaves the version unrecorded when it cannot copy the database";
      script = ''
        ${setupDatabase}
        migrate 001_base
        mkdir state/atc.db-wal

        status=0
        save 1.0.0 2> stderr || status=$?

        assert_equal "$status" 1
        assert_equal "$(list_copies)" ""
      '';
    }
    {
      title = "it puts back the copy from before the migration and keeps the newer database";
      script = ''
        ${setupDatabase}
        migrate 001_base
        save 2.0.0
        date_copy 2.0.0 20260601T000000Z
        migrate 002_later

        run_tool roll-back 20260601T000000Z > stdout

        aside=$(echo copies/*-replaced)
        assert_equal "$(cat stdout)" "systemctl stop atc-daemon.service
        atc-daemon-database: put back $PWD/copies/20260601T000000Z-before-2.0.0 and kept the newer database in $PWD/$aside"
        assert_equal "$(read_migrations state)" 001_base
        assert_equal "$(read_migrations "$aside")" "001_base 002_later"
        assert_equal "$(list_copies)" "before-2.0.0 replaced last-version"
      '';
    }
    {
      title = "it leaves the database and the daemon alone when every copy is from before the time given";
      script = ''
        ${setupDatabase}
        migrate 001_base
        save 2.0.0
        date_copy 2.0.0 20260601T000000Z
        migrate 002_later

        run_tool roll-back 20260601T000001Z > stdout

        assert_equal "$(cat stdout)" "atc-daemon-database: no copy to put back from 20260601T000001Z on"
        assert_equal "$(read_migrations state)" "001_base 002_later"
      '';
    }
    {
      title = "it leaves the database when the version ran no migration, and saves again at its next start";
      script = ''
        ${setupDatabase}
        migrate 001_base
        save 2.0.0
        date_copy 2.0.0 20260601T000000Z

        run_tool roll-back 20260601T000000Z > stdout
        save 2.0.0

        assert_equal "$(cat stdout)" "systemctl stop atc-daemon.service
        atc-daemon-database: the database has the migrations of $PWD/copies/20260601T000000Z-before-2.0.0, so it stays"
        assert_equal "$(list_copies)" "before-2.0.0 before-2.0.0 last-version"
      '';
    }
    {
      title = "it puts back the oldest copy from the time given on, when a newer copy has the later migrations";
      script = ''
        ${setupDatabase}
        migrate 001_base
        save 2.0.0
        date_copy 2.0.0 20260601T000000Z
        migrate 002_later
        save 3.0.0
        date_copy 3.0.0 20260602T000000Z

        run_tool roll-back 20260601T000000Z

        assert_equal "$(read_migrations state)" 001_base
      '';
    }
    {
      title = "it saves no copy when the version it went back to starts";
      script = ''
        ${setupDatabase}
        migrate 001_base
        save 1.0.0
        date_copy 1.0.0 20260601T000000Z
        save 2.0.0
        date_copy 2.0.0 20260602T000000Z
        migrate 002_later
        run_tool roll-back 20260602T000000Z

        save 1.0.0 > stdout

        assert_equal "$(cat stdout)" ""
        assert_equal "$(list_copies)" "before-1.0.0 before-2.0.0 replaced last-version"
      '';
    }
    {
      title = "it starts atc through a wrapper that reads each environment credential into its variable, and passes each file in as a credential";
      script =
        let
          service =
            (buildDaemonSystem {
              environmentCredentials.ATC_GIT_CLONE_TOKEN = "/run/fixture/git-clone-token";
            }).config.systemd.services.atc-daemon;
        in
        ''
          start='${service.serviceConfig.ExecStart}'
          wrapper=''${start%% *}
          rest=''${start#* }
          grep -q 'export ATC_GIT_CLONE_TOKEN=' "$wrapper"
          grep -q 'CREDENTIALS_DIRECTORY/env-ATC_GIT_CLONE_TOKEN' "$wrapper"
          assert_equal "$rest" '${atc}/bin/atc daemon --listen 100.64.0.1:8415 --token-file /run/atc-daemon/gateway-token'
          # credentials
          assert_equal ${lib.escapeShellArg (builtins.toJSON service.serviceConfig.LoadCredential)} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "gateway-token:/run/fixture/gateway-token"
                "imp-token:/run/fixture/imp-token"
                "env-ATC_GIT_CLONE_TOKEN:/run/fixture/git-clone-token"
              ]
            )
          }
        '';
    }
    {
      title = "it exports an environment credential whose variable is named like a shell variable of its own";
      script =
        let
          service =
            (buildDaemonSystem {
              environmentCredentials.value = "/run/fixture/value-token";
            }).config.systemd.services.atc-daemon;
        in
        ''
          start='${service.serviceConfig.ExecStart}'
          wrapper=''${start%% *}
          dir=$(mktemp -d)
          printf 'fixture-value\n' > "$dir/env-value"
          actual=$(CREDENTIALS_DIRECTORY="$dir" "$wrapper" sh -c 'printf %s "''${value-absent}"')

          assert_equal "$actual" 'fixture-value'
        '';
    }
    {
      title = "it rejects an environment credential whose name is not a valid variable name";
      script =
        let
          system = buildDaemonSystem {
            environmentCredentials."BAD-NAME" = "/run/fixture/x";
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.environmentCredentials names variables that are not valid environment variable names (^[A-Za-z_][A-Za-z0-9_]*$): BAD-NAME"
              ]
            )
          }
        '';
    }
    {
      title = "it rejects a clone credential that no environment credential sets";
      script =
        let
          system = buildDaemonSystem {
            workspaces.gitCredentials.FIXTURE_CLONE_TOKEN.hosts = [ "github.com" ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.workspaces.gitCredentials lists variables that services.atc-daemon.environmentCredentials does not set: FIXTURE_CLONE_TOKEN"
              ]
            )
          }
        '';
    }
    {
      title = "it puts git on the service PATH, which atc runs to resolve the ref of a git workspace";
      script =
        let
          service = (buildDaemonSystem { }).config.systemd.services.atc-daemon;
        in
        ''
          actual=$(PATH='${service.environment.PATH}' git --version)

          assert_equal "$actual" 'git version ${pkgs.git.version}'
        '';
    }
    {
      title = "it puts tar on the service PATH, which atc runs to upload a workspace it cloned with a credential";
      script =
        let
          service = (buildDaemonSystem { }).config.systemd.services.atc-daemon;
        in
        ''
          actual=$(PATH='${service.environment.PATH}' tar --version | head -n 1)

          assert_equal "$actual" 'tar (GNU tar) ${pkgs.gnutar.version}'
        '';
    }
    {
      title = "it links a config.json of the targets, principals, default target, agents, auth profiles and workspaces where atc reads it";
      script =
        let
          system = buildDaemonSystem {
            authProfiles.github = {
              secret = "fixture-github";
              kind = "github";
            };
            agents = {
              claude.auth.profiles = [ "github" ];
              codex.args = [
                "--model"
                "gpt-5"
              ];
            };
            environmentCredentials.FIXTURE_CLONE_TOKEN = "/run/fixture/clone-token";
            workspaces.gitCredentials.FIXTURE_CLONE_TOKEN.hosts = [ "github.com" ];
          };
        in
        ''
          cat > expected-script <<'EOF'
          #!${pkgs.runtimeShell}
          set -eu
          mkdir -p /var/lib/atc-daemon/.config/atc
          ln -sfn CONFIG /var/lib/atc-daemon/.config/atc/config.json

          EOF
          jq -S . > expected <<'EOF'
          {
            "agents": {
              "claude": { "auth": { "profiles": ["github"] } },
              "codex": { "args": ["--model", "gpt-5"] }
            },
            "authProfiles": { "github": { "kind": "github", "secret": "fixture-github" } },
            "defaultTarget": "geoffcloud",
            "principals": { "fixture-client": { "targets": ["geoffcloud"] } },
            "targets": {
              "geoffcloud": {
                "impPrefix": "harness-",
                "provider": "imp",
                "tokenFile": "/run/credentials/atc-daemon.service/imp-token",
                "url": "http://127.0.0.1:7070"
              }
            },
            "workspaces": { "gitCredentials": { "FIXTURE_CLONE_TOKEN": { "hosts": ["github.com"] } } }
          }
          EOF

          script=${linkScriptOf system.config.systemd.services.atc-daemon}
          config=$(sed -n 's|^ln -sfn \(/nix/store/[a-z0-9]\{32\}-atc-daemon-config\.json\) /var/lib/atc-daemon/\.config/atc/config\.json$|\1|p' "$script")
          sed "s|$config|CONFIG|" "$script" > actual-script
          jq -S . "$config" > actual

          diff -u expected-script actual-script
          diff -u expected actual
        '';
    }
    {
      title = "it links a config.json that carries each github-app auth profile as written, with and without repos, and fails no assertion when an agent selects both";
      script =
        let
          system = buildDaemonSystem {
            authProfiles = {
              fixture-read = {
                secret = "fixture-app-read";
                kind = "github-app";
                repos = "all";
              };
              fixture-build = {
                secret = "fixture-app-build";
                kind = "github-app";
              };
            };
            agents.claude.auth.profiles = [
              "fixture-read"
              "fixture-build"
            ];
          };
        in
        ''
          jq -S . > expected <<'EOF'
          {
            "agents": { "claude": { "auth": { "profiles": ["fixture-read", "fixture-build"] } } },
            "authProfiles": {
              "fixture-build": { "kind": "github-app", "secret": "fixture-app-build" },
              "fixture-read": { "kind": "github-app", "repos": "all", "secret": "fixture-app-read" }
            },
            "defaultTarget": "geoffcloud",
            "principals": { "fixture-client": { "targets": ["geoffcloud"] } },
            "targets": {
              "geoffcloud": {
                "impPrefix": "harness-",
                "provider": "imp",
                "tokenFile": "/run/credentials/atc-daemon.service/imp-token",
                "url": "http://127.0.0.1:7070"
              }
            }
          }
          EOF

          config=$(sed -n 's|^ln -sfn \(/nix/store/[a-z0-9]\{32\}-atc-daemon-config\.json\) .*$|\1|p' ${linkScriptOf system.config.systemd.services.atc-daemon})
          jq -S . "$config" > actual

          diff -u expected actual
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it passes only the gateway token when impTokenFile is null";
      script =
        let
          system = buildDaemonSystem { impTokenFile = null; };
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            ExecStartPre = [
              "LINK"
              "STAGE"
              "DATABASE save"
            ];
            ExecStart = "${atc}/bin/atc daemon --listen 100.64.0.1:8415 --token-file /run/atc-daemon/gateway-token";
            User = "atc";
            Group = "atc";
            StateDirectory = "atc-daemon";
            StateDirectoryMode = "0700";
            RuntimeDirectory = "atc-daemon";
            RuntimeDirectoryMode = "0700";
            BindReadOnlyPaths = [ "${pkgs.glibc}/lib/ld-linux-x86-64.so.2:/lib64/ld-linux-x86-64.so.2" ];
            LoadCredential = [ "gateway-token:/run/fixture/gateway-token" ];
            Restart = "on-failure";
            RestartSec = 5;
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
          }}
          EOF

          # ExecStartPre holds the link and staging scripts, which the first case's comment covers
          jq -S . <<'EOF' | ${maskScripts} > actual
          ${builtins.toJSON system.config.systemd.services.atc-daemon.serviceConfig}
          EOF

          diff -u expected actual
        '';
    }
    {
      title = "it leaves defaultTarget, agents, authProfiles and workspaces out of config.json, and fails no assertion, when they are unset";
      script =
        let
          system = buildDaemonSystem { defaultTarget = null; };
        in
        ''
          jq -S . > expected <<'EOF'
          {
            "principals": { "fixture-client": { "targets": ["geoffcloud"] } },
            "targets": {
              "geoffcloud": {
                "impPrefix": "harness-",
                "provider": "imp",
                "tokenFile": "/run/credentials/atc-daemon.service/imp-token",
                "url": "http://127.0.0.1:7070"
              }
            }
          }
          EOF

          config=$(sed -n 's|^ln -sfn \(/nix/store/[a-z0-9]\{32\}-atc-daemon-config\.json\) .*$|\1|p' ${linkScriptOf system.config.systemd.services.atc-daemon})
          jq -S . "$config" > actual

          diff -u expected actual
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it fails no assertion for a valid config";
      script =
        let
          system = buildDaemonSystem { };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it rejects a principal granted a target that is not defined";
      script =
        let
          system = buildDaemonSystem {
            principals.fixture-client.targets = [
              "geoffcloud"
              "elsewhere"
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.principals grants targets that services.atc-daemon.targets does not define: fixture-client -> elsewhere"
              ]
            )
          }
        '';
    }
    {
      title = "it names every undefined grant of every principal in one message";
      script =
        let
          system = buildDaemonSystem {
            principals.alpha-client.targets = [ "nowhere" ];
            principals.beta-client.targets = [
              "geoffcloud"
              "elsewhere"
              "faraway"
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.principals grants targets that services.atc-daemon.targets does not define: alpha-client -> nowhere, beta-client -> elsewhere, beta-client -> faraway"
              ]
            )
          }
        '';
    }
    {
      title = "it rejects a default target that is not defined";
      script =
        let
          system = buildDaemonSystem { defaultTarget = "elsewhere"; };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.defaultTarget must name one of services.atc-daemon.targets"
              ]
            )
          }
        '';
    }
    {
      title = "it names every auth profile an agent selects that is not defined";
      script =
        let
          system = buildDaemonSystem {
            authProfiles.github = {
              secret = "fixture-github";
              kind = "github";
            };
            agents = {
              claude.auth.profiles = [
                "github"
                "claude"
              ];
              codex.auth.profiles = [ "codex" ];
              grok = { };
            };
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.agents select auth profiles that services.atc-daemon.authProfiles does not define: claude -> claude, codex -> codex"
              ]
            )
          }
        '';
    }
    {
      title = "it names an MCP server whose auth profile is not defined, though the agent selects only defined ones";
      script =
        let
          system = buildDaemonSystem {
            authProfiles.github = {
              secret = "fixture-github";
              kind = "github";
            };
            agents.claude.auth = {
              profiles = [ "github" ];
              mcpServers.linear = {
                url = "https://mcp.linear.app/mcp";
                profile = "linear";
              };
            };
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "services.atc-daemon.agents select auth profiles that services.atc-daemon.authProfiles does not define: claude mcpServers.linear -> linear"
              ]
            )
          }
        '';
    }
    {
      title = "it links geoffcloud a config.json whose target names the agent image and its atc, boots each imp elastic at 1024 MiB up to 3072 MiB, and rebinds a session whose profiles changed, whose claude, boxxy-build and boxxy-read sign in through the broker profiles, whose pepys-telemetry profile alone turns on telemetry and sets no variable, whose entries set no OpenTelemetry variable, whose codex signs in through the ChatGPT subscription and selects the pepys-telemetry profile, whose claude, boxxy-build and boxxy-read turn the Artifact tool off in settings and env, add no attribution to a commit or a pull request, and deny the question tool, whose boxxy-build and boxxy-read load no plug-in, the build entry with the github-build GitHub App profile on the repo of the session in place of github, the codex sign-in and the commit identity of the owner and the read entry with the github-read GitHub App profile on every repo as its one GitHub profile, which sets no clone credential, whose boxxy and nixie service clients may use the target, which clones its workspaces from the socket of the git mirror, which gets the verify upload address, a placeholder for the upload token that impd adds and the op:// reference of that token, and whose claude and codex alone load every skill under the current link";
      script = ''
        jq -S . > expected <<'EOF'
        {
          "agents": {
            "boxxy-build": {
              "auth": {
                "mcpServers": { "linear": { "profile": "linear", "url": "https://mcp.linear.app/mcp" } },
                "profiles": ["claude", "github-build", "linear", "op-connect", "pepys-telemetry", "stickybeak", "codex", "files-upload"]
              },
              "env": {
                "CLAUDE_CODE_DISABLE_ARTIFACT": "1",
                "CLOUD_FILES_TOKEN_REF": "op://imp/files-upload-token/credential",
                "CLOUD_FILES_URL": "https://files.geoff.cloud/api/files",
                "GIT_AUTHOR_EMAIL": "3013783+zgeoff@users.noreply.github.com",
                "GIT_AUTHOR_NAME": "zgeoff",
                "GIT_COMMITTER_EMAIL": "3013783+zgeoff@users.noreply.github.com",
                "GIT_COMMITTER_NAME": "zgeoff"
              },
              "kind": "claude",
              "settings": { "attribution": { "commit": "", "pr": "", "sessionUrl": false }, "enableArtifact": false, "permissions": { "deny": ["Artifact", "AskUserQuestion"] } }
            },
            "boxxy-read": {
              "auth": {
                "mcpServers": { "linear": { "profile": "linear", "url": "https://mcp.linear.app/mcp" } },
                "profiles": ["claude", "github-read", "linear", "op-connect", "pepys-telemetry", "stickybeak", "files-upload"]
              },
              "env": {
                "CLAUDE_CODE_DISABLE_ARTIFACT": "1",
                "CLOUD_FILES_TOKEN_REF": "op://imp/files-upload-token/credential",
                "CLOUD_FILES_URL": "https://files.geoff.cloud/api/files"
              },
              "kind": "claude",
              "settings": { "attribution": { "commit": "", "pr": "", "sessionUrl": false }, "enableArtifact": false, "permissions": { "deny": ["Artifact", "AskUserQuestion"] } }
            },
            "claude": {
              "auth": {
                "mcpServers": { "linear": { "profile": "linear", "url": "https://mcp.linear.app/mcp" } },
                "profiles": ["claude", "github", "linear", "op-connect", "pepys-telemetry", "stickybeak", "codex", "files-upload"]
              },
              "env": {
                "CLAUDE_CODE_DISABLE_ARTIFACT": "1",
                "CLOUD_FILES_TOKEN_REF": "op://imp/files-upload-token/credential",
                "CLOUD_FILES_URL": "https://files.geoff.cloud/api/files"
              },
              "skills": ["/var/lib/boxxy-skills/current/skills/*"],
              "settings": { "attribution": { "commit": "", "pr": "", "sessionUrl": false }, "enableArtifact": false, "permissions": { "deny": ["Artifact", "AskUserQuestion"] } }
            },
            "codex": {
              "auth": { "profiles": ["codex", "github", "pepys-telemetry", "stickybeak"] },
              "skills": ["/var/lib/boxxy-skills/current/skills/*"]
            }
          },
          "authProfiles": {
            "claude": {
              "header": "authorization",
              "host": "api.anthropic.com",
              "scheme": "bearer",
              "secret": "claude-setup-token"
            },
            "codex": {
              "header": "authorization",
              "host": "chatgpt.com",
              "kind": "oauth",
              "scheme": "bearer",
              "secret": "codex-chatgpt"
            },
            "files-upload": {
              "env": { "CLOUD_FILES_TOKEN": "broker-placeholder" },
              "header": "authorization",
              "host": "files.geoff.cloud",
              "scheme": "bearer",
              "secret": "files-upload"
            },
            "github": { "kind": "github", "secret": "github-imp-agents" },
            "github-build": { "kind": "github-app", "secret": "gh-build" },
            "github-read": { "kind": "github-app", "repos": "all", "secret": "gh-read" },
            "linear": {
              "header": "authorization",
              "host": "mcp.linear.app",
              "scheme": "bearer",
              "secret": "linear-imp-agents"
            },
            "op-connect": {
              "env": {
                "OP_CONNECT_HOST": "https://op-connect.imp.internal",
                "OP_CONNECT_TOKEN": "broker-placeholder"
              },
              "header": "authorization",
              "host": "op-connect.imp.internal",
              "scheme": "bearer",
              "secret": "op-connect"
            },
            "pepys-telemetry": {
              "header": "authorization",
              "host": "pepys.imp.internal",
              "scheme": "bearer",
              "secret": "pepys-telemetry",
              "telemetry": { "logs": true }
            },
            "stickybeak": {
              "env": {
                "STICKYBEAK_TOKEN": "broker-placeholder",
                "STICKYBEAK_URL": "https://stickybeak.imp.internal"
              },
              "header": "authorization",
              "host": "stickybeak.imp.internal",
              "scheme": "bearer",
              "secret": "stickybeak"
            }
          },
          "defaultTarget": "geoffcloud",
          "principals": {
            "0hpE6styFKfCcbWrvigzCp9HbZU5nVgY": { "targets": ["geoffcloud"] },
            "service:boxxy": { "targets": ["geoffcloud"] },
            "service:nixie": { "targets": ["geoffcloud"] },
            "service:wringer-ro": { "targets": ["geoffcloud"] }
          },
          "targets": {
            "geoffcloud": {
              "cloneMirror": { "socket": "${topology.gitMirror.socket}" },
              "guestATC": "/usr/local/bin/atc",
              "image": "agent",
              "impPrefix": "harness-",
              "maxMemoryMib": 3072,
              "memoryMib": 1024,
              "provider": "imp",
              "rebindChangedAuth": true,
              "tokenFile": "/run/credentials/atc-daemon.service/imp-token",
              "url": "http://127.0.0.1:7070"
            }
          }
        }
        EOF

        config=$(sed -n 's|^ln -sfn \(/nix/store/[a-z0-9]\{32\}-atc-daemon-config\.json\) .*$|\1|p' ${linkScriptOf geoffcloud.config.systemd.services.atc-daemon})
        jq -S . "$config" > actual

        diff -u expected actual
      '';
    }
    {
      title = "it adds no service, user or group, and fails no assertion, when it is off";
      script =
        let
          system = buildModuleSystem ../modules/atc-daemon.nix {
            services.atc-daemon = {
              enable = false;
            };
          };
        in
        ''
          # what the module adds
          assert_equal ${
            lib.escapeShellArg (
              builtins.toJSON {
                service = system.config.systemd.services ? atc-daemon;
                user = system.config.users.users ? atc;
                group = system.config.users.groups ? atc;
              }
            )
          } ${
            lib.escapeShellArg (
              builtins.toJSON {
                service = false;
                user = false;
                group = false;
              }
            )
          }
          # failed assertions
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
  ];
in
pkgs.runCommand "atc-daemon-check"
  {
    nativeBuildInputs = [
      pkgs.diffutils
      pkgs.gnused
      pkgs.jq
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    ${buildRunCasesCommand "atc-daemon" (renderCases cases)}
    touch $out
  ''
