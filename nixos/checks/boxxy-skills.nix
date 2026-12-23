# Checks services.boxxy-skills: the units the module generates, and the keeping script run in the
# build sandbox against a bare repo that each case builds in its own directory, with commits of
# chosen committer dates, in place of GitHub. Each case runs the script under env -i with a HOME and
# TMPDIR of its own, as a bun test.
# Run: bun run test:nixos boxxy-skills
{ nixpkgs, imp }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  testUtilsCheck = import ./test-utils-check.nix { inherit pkgs imp; };
  buildRunCasesCommand = import ./test-utils/build-run-cases-command.nix { inherit pkgs; };
  renderCases = import ./test-utils/render-cases.nix { inherit lib; };
  buildModuleSystem = import ./test-utils/build-module-system.nix { inherit pkgs; };

  keep = "${
    (buildModuleSystem ../modules/boxxy-skills.nix { services.boxxy-skills.enable = true; })
    .config.services.boxxy-skills.package
  }/bin/boxxy-skills";

  # The runtime every script case needs: the state directory, an origin repo, commit, which makes
  # a commit with a file and a committer date given as days before now, and run_keep, which runs
  # the script against the origin with the case's state and records its exit status, stdout and
  # stderr. A case that wants the script to keep fewer commits passes KEEP_DAYS and KEEP_NEWEST.
  setupTest = ''
    mkdir home tmp state
    export GIT_CONFIG_GLOBAL="$PWD/gitconfig"
    export GIT_CONFIG_SYSTEM=/dev/null
    git config --global user.name tester
    git config --global user.email tester@example.com
    git config --global init.defaultBranch main
    git config --global maintenance.auto false
    git init --quiet origin
    now=$(date +%s)
    trap 'chmod -R u+w "$PWD"' EXIT

    commit() {
      local days_ago=$1 name=$2
      echo "$name" > "origin/$name.md"
      mkdir -p origin/skills
      echo "# $name" > "origin/skills/$name.md"
      git -C origin add -A
      GIT_AUTHOR_DATE="$((now - days_ago * 86400)) +0000" GIT_COMMITTER_DATE="$((now - days_ago * 86400)) +0000" \
        git -C origin commit --quiet -m "$name"
      git -C origin rev-parse HEAD
    }

    run_keep() {
      status=0
      env -i PATH="$PATH" HOME="$PWD/home" TMPDIR="$PWD/tmp" GIT_CONFIG_NOSYSTEM=1 \
        REPO_URL="''${REPO_URL:-$PWD/origin}" BRANCH=main KEEP_DAYS=''${KEEP_DAYS:-60} \
        KEEP_NEWEST=''${KEEP_NEWEST:-20} STATE_DIR="$PWD/state" ${keep} > stdout 2> stderr || status=$?
    }
  '';

  cases = [
    {
      title = "it runs every ten minutes and once at boot as its own user in a sandbox that writes only its state directory";
      script =
        let
          config =
            (buildModuleSystem ../modules/boxxy-skills.nix { services.boxxy-skills.enable = true; }).config;
          service = config.systemd.services.boxxy-skills;
          timer = config.systemd.timers.boxxy-skills;
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            service = {
              description = "skills folders for the atc daemon";
              after = [ "network-online.target" ];
              wants = [ "network-online.target" ];
              wantedBy = [ ];
              environment = {
                REPO_URL = "https://github.com/zgeoff/skills";
                BRANCH = "main";
                KEEP_DAYS = "60";
                KEEP_NEWEST = "20";
                STATE_DIR = "/var/lib/boxxy-skills";
                HOME = "/var/empty";
                GIT_CONFIG_NOSYSTEM = "1";
              };
              serviceConfig = {
                Type = "oneshot";
                ExecStart = "${config.services.boxxy-skills.package}/bin/boxxy-skills";
                ExecStartPost = "+${config.services.boxxy-skills.successPackage}/bin/boxxy-skills-success";
                User = "boxxy-skills";
                Group = "boxxy-skills";
                UMask = "0022";
                StateDirectory = "boxxy-skills";
                StateDirectoryMode = "0755";
                NoNewPrivileges = true;
                CapabilityBoundingSet = "";
                AmbientCapabilities = "";
                ProtectSystem = "strict";
                ProtectHome = true;
                PrivateTmp = true;
                PrivateDevices = true;
                ProtectKernelTunables = true;
                ProtectKernelModules = true;
                ProtectKernelLogs = true;
                ProtectControlGroups = true;
                ProtectClock = true;
                ProtectHostname = true;
                ProtectProc = "invisible";
                ProcSubset = "pid";
                RestrictSUIDSGID = true;
                RestrictNamespaces = true;
                RestrictRealtime = true;
                LockPersonality = true;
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
                OnBootSec = "1min";
                OnUnitActiveSec = "10min";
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
                after
                wants
                wantedBy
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
          config =
            (buildModuleSystem ../modules/boxxy-skills.nix { services.boxxy-skills.enable = false; }).config;
        in
        ''
          assert_equal ${
            lib.escapeShellArg (
              builtins.toJSON {
                service = config.systemd.services ? boxxy-skills;
                timer = config.systemd.timers ? boxxy-skills;
              }
            )
          } '{"service":false,"timer":false}'
        '';
    }
    {
      title = "it keeps the newest 20 commits whatever their age, and no older one";
      script = ''
        ${setupTest}
        for index in $(seq 1 22); do
          hash=$(commit $((200 + 30 - index)) "old-$index")
          echo "$hash" >> hashes
        done

        run_keep

        assert_equal "$status" 0
        diff -u /dev/null stderr
        # the folders: the newest 20 commits, which are the last 20 of the file
        diff -u <(tail -n 20 hashes | sort) <(ls -A state | grep -vxE '\.repo\.git|current' | sort)
      '';
    }
    {
      title = "it keeps each commit of the last 60 days past the newest 20, and drops one older than that";
      script = ''
        ${setupTest}
        commit 100 ancient > ancient
        for index in $(seq 1 25); do
          commit $((26 - index)) "recent-$index" >> recent
        done

        run_keep

        assert_equal "$status" 0
        diff -u /dev/null stderr
        diff -u <(sort recent) <(ls -A state | grep -vxE '\.repo\.git|current' | sort)
      '';
    }
    {
      title = "it writes the files of each commit read-only, in folders that every user may read";
      script = ''
        ${setupTest}
        hash=$(commit 1 notes)

        run_keep

        assert_equal "$status" 0
        assert_equal "$(cat "state/$hash/skills/notes.md")" "# notes"
        # the modes of the folders and the file
        assert_equal "$(stat -c '%a' "state/$hash" "state/$hash/skills" "state/$hash/skills/notes.md")" "$(printf '555\n555\n444')"
        # the folders beside it
        assert_equal "$(ls -A state | sort)" "$(printf '%s\n.repo.git\ncurrent' "$hash" | sort)"
      '';
    }
    {
      title = "it leaves a folder it already wrote as it is, and writes only the folder of the new commit";
      script = ''
        ${setupTest}
        first=$(commit 3 first)
        run_keep
        stat -c '%i' "state/$first" > inode
        second=$(commit 1 second)

        run_keep

        assert_equal "$status" 0
        assert_equal "$(stat -c '%i' "state/$first")" "$(cat inode)"
        assert_equal "$(cat "state/$second/skills/second.md")" "# second"
        # the commit's tree holds the file of the commit before it
        assert_equal "$(cat "state/$second/skills/first.md")" "# first"
      '';
    }
    {
      title = "it removes the folder of a commit it does not keep, and nothing else in the state directory";
      script = ''
        ${setupTest}
        commit 1 notes > hash
        stray=ffffffffffffffffffffffffffffffffffffffff
        mkdir -p "state/$stray/skills" state/other-folder
        echo old > "state/$stray/skills/old.md"
        echo keep > state/notes.txt
        chmod -R a-w "state/$stray"

        run_keep

        assert_equal "$status" 0
        # the state directory
        assert_equal "$(ls -A state | sort)" "$(printf '%s\n.repo.git\ncurrent\nnotes.txt\nother-folder' "$(cat hash)" | sort)"
      '';
    }
    {
      title = "it clears a read-only unpack that an earlier run left before its rename, and leaves folders named like one";
      script = ''
        ${setupTest}
        commit 1 notes > hash
        stale=.export-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        mkdir -p "state/$stale/skills" state/.export-notes state/.exporting
        echo half > "state/$stale/skills/half.md"
        chmod -R a-w "state/$stale"

        run_keep

        assert_equal "$status" 0
        assert_equal "$(ls -A state | sort)" "$(printf '%s\n.export-notes\n.exporting\n.repo.git\ncurrent' "$(cat hash)" | sort)"
      '';
    }
    {
      title = "it keeps the executable bit of a file the repo marks executable";
      script = ''
        ${setupTest}
        mkdir -p origin/skills
        printf '#!/bin/sh\n' > origin/skills/run.sh
        chmod 755 origin/skills/run.sh
        hash=$(commit 1 notes)

        run_keep

        assert_equal "$status" 0
        assert_equal "$(stat -c '%a' "state/$hash/skills/run.sh" "state/$hash/skills/notes.md")" "$(printf '555\n444')"
      '';
    }
    {
      title = "it moves current to the folder of the newest commit";
      script = ''
        ${setupTest}
        commit 3 first
        run_keep
        newest=$(commit 1 second)

        run_keep

        assert_equal "$status" 0
        assert_equal "$(readlink state/current)" "$newest"
      '';
    }
    {
      title = "it keeps the folder that current links to, past its window, when the export of the newest commit fails";
      script = ''
        ${setupTest}
        linked=$(commit 100 first)
        run_keep
        newest=$(commit 1 second)
        # a file in the folder's place fails the export's rename
        touch "state/$newest"

        KEEP_NEWEST=1 run_keep

        assert_equal "$status" 1
        assert_equal "$(readlink state/current)" "$linked"
        assert_equal "$(cat state/current/skills/first.md)" "# first"
      '';
    }
    {
      title = "it fails and leaves every folder as it is when the fetch fails";
      script = ''
        ${setupTest}
        commit 1 notes > hash
        run_keep
        stray=ffffffffffffffffffffffffffffffffffffffff
        mkdir -p "state/$stray"
        ls -A state | sort > before

        REPO_URL="$PWD/missing" run_keep

        assert [ "$status" -ne 0 ]
        diff -u before <(ls -A state | sort)
        assert_equal "$(cat "state/$(cat hash)/skills/notes.md")" "# notes"
      '';
    }
  ];
in
pkgs.runCommand "boxxy-skills-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.diffutils
      pkgs.git
      pkgs.gnugrep
      pkgs.jq
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    # fixed, so the modes the cases assert do not depend on the builder's umask
    umask 022
    ${buildRunCasesCommand "boxxy-skills" (renderCases cases)}
    touch $out
  ''
