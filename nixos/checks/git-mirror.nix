# Evaluates services.git-mirror apart from any host's config and checks the units it defines, runs
# the access hook of git daemon against mirrors with fresh, stale and no public check, and builds
# the package to check that it carries the service's modules and none of its tests, and that
# the contract and its dependencies load from it with installs off. The git daemon unit's address
# against the exposure registry is checked in exposure.nix, and the units run in git-mirror-vm.nix.
# Each case runs on its own, in a fresh directory, as a bun test.
# Run: bun run test:nixos git-mirror
{ nixpkgs, imp }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  testUtilsCheck = import ./test-utils-check.nix { inherit pkgs imp; };
  buildRunCasesCommand = import ./test-utils/build-run-cases-command.nix { inherit pkgs; };
  renderCases = import ./test-utils/render-cases.nix { inherit lib; };
  buildModuleSystem = import ./test-utils/build-module-system.nix { inherit pkgs; };
  package = pkgs.callPackage ../packages/git-mirror.nix { };

  system = buildModuleSystem ../modules/git-mirror.nix {
    services.git-mirror = {
      enable = true;
      inherit package;
      socketGroup = "atc";
    };
  };
  units = system.config.systemd.services;
  daemonExecStart = units.git-mirror-daemon.serviceConfig.ExecStart;

  cases = [
    {
      title = "it runs the service as its own user with no capabilities, writing only the mirrors, its state and its socket directory";
      script = ''
        jq -S . > expected <<'EOF'
        ${builtins.toJSON {
          after = [ "network-online.target" ];
          environment = {
            BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
            GIT_MIRROR_ADDRESS = "169.254.77.1";
            GIT_MIRROR_DIRECTORY = "/var/lib/git-mirror";
            GIT_MIRROR_GITHUB_API = "https://api.github.com";
            GIT_MIRROR_PORT = "9418";
            GIT_MIRROR_SOCKET = "/run/git-mirror/rpc.sock";
            GIT_MIRROR_STATE_DIRECTORY = "/var/lib/git-mirror-state";
          };
          unitConfig = {
            After = "network-online.target";
            Description = "git mirror service";
            RequiresMountsFor = [ "/var/lib/git-mirror" ];
            Wants = "network-online.target";
          };
          serviceConfig = {
            AmbientCapabilities = "";
            CapabilityBoundingSet = "";
            ExecStart = "${package}/bin/git-mirror-service";
            ExecStartPre = "+${pkgs.coreutils}/bin/install -d -m 0755 -o git-mirror -g git-mirror /var/lib/git-mirror";
            Group = "git-mirror";
            LockPersonality = true;
            NoNewPrivileges = true;
            PrivateDevices = true;
            ProcSubset = "pid";
            ProtectClock = true;
            ProtectControlGroups = true;
            ProtectHome = true;
            ProtectHostname = true;
            ProtectKernelLogs = true;
            ProtectKernelModules = true;
            ProtectKernelTunables = true;
            ProtectProc = "invisible";
            ProtectSystem = "strict";
            ReadWritePaths = [
              "/var/lib/git-mirror"
              "/run/git-mirror"
            ];
            Restart = "on-failure";
            RestartSec = 5;
            RestrictAddressFamilies = [
              "AF_UNIX"
              "AF_INET"
              "AF_INET6"
            ];
            RestrictNamespaces = true;
            RestrictRealtime = true;
            RestrictSUIDSGID = true;
            StateDirectory = "git-mirror-state";
            StateDirectoryMode = "0755";
            UMask = "0022";
            User = "git-mirror";
          };
          wantedBy = [ "multi-user.target" ];
          wants = [ "network-online.target" ];
        }}
        EOF

        ${lib.getExe pkgs.jq} -S '{after, environment, unitConfig, serviceConfig, wantedBy, wants} | del(.environment.PATH)' <<'EOF' > actual
        ${builtins.toJSON {
          inherit (units.git-mirror)
            after
            environment
            unitConfig
            serviceConfig
            wantedBy
            wants
            ;
        }}
        EOF

        diff -u expected actual
      '';
    }
    {
      title = "it runs git daemon on the address with upload-pack alone, as a user with no write access, no capabilities and the mirrors read-only, in the imp-host network namespace";
      script = ''
        hook=$(printf '%s' ${lib.escapeShellArg daemonExecStart} | sed -n 's|.*--access-hook=\([^ ]*\) .*|\1|p')

        assert_equal ${lib.escapeShellArg daemonExecStart} "${pkgs.git}/bin/git daemon --listen=169.254.77.1 --port=9418 --base-path=/var/lib/git-mirror --disable=receive-pack --disable=upload-archive --forbid-override=receive-pack --forbid-override=upload-archive --access-hook=$hook --log-destination=stderr /var/lib/git-mirror"

        jq -S . > expected <<'EOF'
        ${builtins.toJSON {
          AmbientCapabilities = "";
          CapabilityBoundingSet = "";
          Group = "git-mirror-daemon";
          MemoryDenyWriteExecute = true;
          NetworkNamespacePath = "/run/git-mirror-netns/imp-host";
          NoNewPrivileges = true;
          ProtectSystem = "strict";
          User = "git-mirror-daemon";
        }}
        EOF
        ${lib.getExe pkgs.jq} -S 'with_entries(select(.key | IN("AmbientCapabilities", "CapabilityBoundingSet", "Group", "MemoryDenyWriteExecute", "NetworkNamespacePath", "NoNewPrivileges", "ProtectSystem", "User")))' <<'EOF' > actual
        ${builtins.toJSON units.git-mirror-daemon.serviceConfig}
        EOF
        diff -u expected actual

        assert_equal ${lib.escapeShellArg (builtins.toJSON units.git-mirror-daemon.environment.GIT_CONFIG_NOSYSTEM)} '"1"'

        assert_equal ${lib.escapeShellArg (builtins.toJSON (lib.elem "/var/lib/git-mirror" units.git-mirror-daemon.serviceConfig.BindReadOnlyPaths))} true
        assert_equal ${lib.escapeShellArg (builtins.toJSON units.git-mirror-daemon.serviceConfig.RootDirectory)} '"/run/confinement/%n"'
      '';
    }
    {
      title = "it trusts the mirrors ownership in the daemon global git config, which git reads for safe.directory";
      script = ''
        config=${lib.escapeShellArg units.git-mirror-daemon.environment.GIT_CONFIG_GLOBAL}

        assert_equal "$(cat "$config")" "$(printf '[safe]\n\tdirectory = /var/lib/git-mirror/*')"
      '';
    }
    {
      title = "it stops and starts git-mirror-netns and git daemon with imp-host, and starts git daemon only on git-mirror-netns";
      script = ''
        jq -S . > expected <<'EOF'
        ${builtins.toJSON {
          daemon = {
            after = [ "git-mirror-netns.service" ];
            bindsTo = [ "git-mirror-netns.service" ];
            partOf = [ "imp-host.service" ];
            wantedBy = [
              "multi-user.target"
              "imp-host.service"
            ];
          };
          netns = {
            after = [ "imp-host.service" ];
            bindsTo = [ "imp-host.service" ];
            partOf = [ "imp-host.service" ];
            wantedBy = [
              "multi-user.target"
              "imp-host.service"
            ];
          };
        }}
        EOF
        jq -S . > actual <<'EOF'
        ${builtins.toJSON {
          daemon = {
            inherit (units.git-mirror-daemon)
              after
              bindsTo
              partOf
              wantedBy
              ;
          };
          netns = {
            inherit (units.git-mirror-netns)
              after
              bindsTo
              partOf
              wantedBy
              ;
          };
        }}
        EOF
        diff -u expected actual
      '';
    }
    {
      title = "it creates tank/git-mirror unencrypted with a 12G quota, and mounts it at the mirrors directory after the dataset unit";
      script = ''
        script=${lib.escapeShellArg units.git-mirror-dataset.serviceConfig.ExecStart}

        grep -F 'zfs create -o mountpoint=legacy -o encryption=off "$dataset"' "$script"
        grep -F 'zfs set quota=12G "$dataset"' "$script"
        grep -F "dataset=tank/git-mirror" "$script"

        assert_equal ${
          lib.escapeShellArg (
            builtins.toJSON {
              inherit (system.config.fileSystems."/var/lib/git-mirror") device fsType options;
            }
          )
        } ${
          lib.escapeShellArg (
            builtins.toJSON {
              device = "tank/git-mirror";
              fsType = "zfs";
              options = [
                "nofail"
                "x-systemd.requires=git-mirror-dataset.service"
              ];
            }
          )
        }
      '';
    }
    {
      title = "it creates the socket directory for the atc group, setgid, and the metrics file for the service user";
      script = ''
        assert_equal ${lib.escapeShellArg (builtins.toJSON (lib.filter (lib.hasInfix "git-mirror") system.config.systemd.tmpfiles.rules))} ${
          lib.escapeShellArg (
            builtins.toJSON [
              "d /run/git-mirror 2750 git-mirror atc -"
              "f /var/lib/node-exporter/textfile/git_mirror.prom 0644 git-mirror git-mirror -"
            ]
          )
        }
      '';
    }
    {
      title = "it serves a mirror with a public check of the last hour, and refuses one that is older, missing or malformed";
      script = ''
        hook=$(printf '%s' ${lib.escapeShellArg daemonExecStart} | sed -n 's|.*--access-hook=\([^ ]*\) .*|\1|p')

        mkdir fresh edge stale none bad
        date +%s > fresh/public-check
        echo $(( $(date +%s) - 3599 )) > edge/public-check
        echo $(( $(date +%s) - 3700 )) > stale/public-check
        echo "yesterday" > bad/public-check

        status=0; "$hook" upload-pack "$PWD/fresh" > out || status=$?
        assert_equal "$status $(cat out)" "0 "
        status=0; "$hook" upload-pack "$PWD/edge" > out || status=$?
        assert_equal "$status $(cat out)" "0 "
        status=0; "$hook" upload-pack "$PWD/stale" > out || status=$?
        assert_equal "$status $(cat out)" "1 the mirror's last public check is too old"
        status=0; "$hook" upload-pack "$PWD/none" > out || status=$?
        assert_equal "$status $(cat out)" "1 the mirror has no passing public check"
        status=0; "$hook" upload-pack "$PWD/bad" > out || status=$?
        assert_equal "$status $(cat out)" "1 the mirror has no passing public check"
      '';
    }
    {
      title = "it packages the service modules without the tests, mocks or stand-ins";
      script = ''
        cat > expected <<'EOF'
        ./build-git-environment.ts
        ./build-network-arguments.ts
        ./create-clone-mirror.ts
        ./create-keyed-lock.ts
        ./create-metrics.ts
        ./create-mirror-state.ts
        ./expire-holds.ts
        ./find-remote-ref.ts
        ./format-cause.ts
        ./format-metrics.ts
        ./list-mirrors.ts
        ./load-git-mirror-config.ts
        ./main.ts
        ./make-git-runner.ts
        ./measure-directory-size.ts
        ./parse-repo-url.ts
        ./pick-failure-kind.ts
        ./pick-fetch-outcome.ts
        ./pick-wanted-commit.ts
        ./read-commit.ts
        ./read-directory-entries.ts
        ./read-mirror-refs.ts
        ./read-repo-id.ts
        ./refresh-mirror-size.ts
        ./remove-mirror.ts
        ./run-background-clone.ts
        ./run-mirror-fetch.ts
        ./run-repo-id-check.ts
        ./run-startup.ts
        ./run-upkeep.ts
        ./serve-clone-mirror.ts
        ./to-ref-map.ts
        ./types.ts
        ./write-public-check.ts
        ./write-unreachable-holds.ts
        EOF

        src=$(sed -n 's|^exec bun --no-install run \(/nix/store/[^ ]*\)/main\.ts$|\1|p' ${package}/bin/git-mirror-service)
        (cd "$src" && find . -path ./node_modules -prune -o -type f -print | LC_ALL=C sort) > actual

        diff -u expected actual
      '';
    }
    {
      title = "it loads the contract and the oRPC server from the package, with installs off, the contract own oRPC version nested";
      script = ''
        src=$(sed -n 's|^exec bun --no-install run \(/nix/store/[^ ]*\)/main\.ts$|\1|p' ${package}/bin/git-mirror-service)
        cat > load.ts <<EOF
        import { cloneMirrorContract } from '$src/node_modules/@atcx/contract/dist/clone-mirror/index.js';
        import { implement } from '$src/node_modules/@orpc/server/dist/index.mjs';
        import { parseRepoURL } from '$src/parse-repo-url.ts';

        console.log(Object.keys(cloneMirrorContract).join(' '), typeof implement, parseRepoURL('https://github.com/a/b')?.path);
        EOF

        HOME="$PWD" ${pkgs.bun}/bin/bun --no-install run load.ts > out 2> err

        assert_equal "$(cat out)" "fetch function github.com/a/b.git"
        assert_equal "$(cat err)" ""
        test -d "$src/node_modules/@atcx/contract/node_modules/@orpc/contract"
      '';
    }
    {
      title = "it puts git on the service path";
      script = ''
        grep -F ${lib.escapeShellArg "${pkgs.git}/bin"} ${package}/bin/git-mirror-service
      '';
    }
  ];
in
pkgs.runCommand "git-mirror-check"
  {
    nativeBuildInputs = [
      pkgs.diffutils
      pkgs.gnused
      pkgs.findutils
      pkgs.jq
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    ${buildRunCasesCommand "git-mirror" (renderCases cases)}
    touch $out
  ''
