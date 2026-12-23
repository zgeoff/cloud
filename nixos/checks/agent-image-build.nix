# Checks services.agent-image-build: the units the module generates, and the build script run in the
# build sandbox against a local git origin, with the stand-in podman of
# test-utils/build-stub-imp-host-podman.nix for imp-host, the stand-in bun of
# test-utils/build-stub-agent-image-bun.nix for the build script's run, and the stand-in sleep of
# test-utils/build-stub-sleep.nix for its pauses, with 3 tries for impd. Each case runs on its own,
# in a fresh directory, with its own origin, impd state, credentials and state directory, and the
# script under env -i with a HOME and TMPDIR of its own, as a bun test.
# Run: bun run test:nixos agent-image-build
{ nixpkgs, imp }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  testUtilsCheck = import ./test-utils-check.nix { inherit pkgs imp; };
  buildRunCasesCommand = import ./test-utils/build-run-cases-command.nix { inherit pkgs; };
  renderCases = import ./test-utils/render-cases.nix { inherit lib; };
  buildModuleSystem = import ./test-utils/build-module-system.nix { inherit pkgs; };
  stubImpHostPodman = import ./test-utils/build-stub-imp-host-podman.nix { inherit pkgs; };
  stubAgentImageBun = import ./test-utils/build-stub-agent-image-bun.nix { inherit pkgs; };
  stubSleep = import ./test-utils/build-stub-sleep.nix { inherit pkgs; };

  enabled = {
    services.agent-image-build = {
      enable = true;
      impdURL = "http://127.0.0.1:7070";
      impTokenFile = "/var/lib/tank-cloud/host-secrets/agent-image-build/imp-token";
    };
  };

  build = "${(buildModuleSystem ../modules/agent-image-build.nix enabled).config.services.agent-image-build.package}/bin/agent-image-build";

  # The runtime every script case needs: its directories, an empty origin repository with a main
  # branch, git that reads no config outside the case and never starts its maintenance, and
  # run_build, which runs the script against the origin, the stand-ins and the case's state, and
  # records its exit status, stdout, stderr and the clock around it.
  setupTest = ''
    mkdir home tmp state impd build credentials origin textfile
    export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
    export GIT_AUTHOR_NAME="Fixture Author" GIT_AUTHOR_EMAIL=author@example.com
    export GIT_COMMITTER_NAME="Fixture Author" GIT_COMMITTER_EMAIL=author@example.com
    git -C origin init -q -b main
    git -C origin config maintenance.auto false

    # assert_metric <commit> <0 or 1>: the one sample the build wrote for the commit
    assert_metric() {
      assert_equal "$(grep '^agent_image_build_failed' textfile/agent_image_build.prom)" "agent_image_build_failed{commit=\"$1\"} $2"
      # the temporary file the write moves into place
      assert_equal "$(ls -A textfile)" agent_image_build.prom
    }

    run_build() {
      before=$(date +%s)
      status=0
      env -i PATH="$PATH" HOME="$PWD/home" TMPDIR="$PWD/tmp" \
        GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
        GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=maintenance.auto GIT_CONFIG_VALUE_0=false \
        REPO_URL="$PWD/origin" STATE_DIR="$PWD/state" IMP_URL=http://127.0.0.1:7070 \
        CREDENTIALS_DIRECTORY="$PWD/credentials" TEXTFILE_DIR="$PWD/textfile" PODMAN=${stubImpHostPodman} IMPD_STATE="$PWD/impd" \
        BUN=${stubAgentImageBun} BUILD_STATE="$PWD/build" SLEEP=${stubSleep} SLEEP_LOG="$PWD/sleep.log" \
        AGENT_IMAGE_WAIT_TRIES=3 ${build} > stdout 2> stderr || status=$?
      after=$(date +%s)
    }
  '';

  cases = [
    {
      title = "it checks every 5 minutes as root, once the token file exists, and a switch leaves a running build alone";
      script =
        let
          config = (buildModuleSystem ../modules/agent-image-build.nix enabled).config;
          service = config.systemd.services.agent-image-build;
          timer = config.systemd.timers.agent-image-build;
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            service = {
              description = "agent image build from main";
              wantedBy = [ ];
              after = [ "network-online.target" ];
              wants = [ "network-online.target" ];
              restartIfChanged = false;
              unitConfig.ConditionPathExists = "/var/lib/tank-cloud/host-secrets/agent-image-build/imp-token";
              environment = {
                REPO_URL = "https://github.com/zgeoff/cloud.git";
                STATE_DIR = "/var/lib/agent-image-build";
                HOME = "/var/lib/agent-image-build";
                IMP_URL = "http://127.0.0.1:7070";
                TEXTFILE_DIR = "/var/lib/node-exporter/textfile";
                # the podman module wraps pkgs.podman with the system's runtimes, so the unit runs
                # the system's own podman
                PODMAN = "${config.virtualisation.podman.package}/bin/podman";
                BUN = "${pkgs.bun}/bin/bun";
                BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
              };
              serviceConfig = {
                Type = "oneshot";
                ExecStart = "${config.services.agent-image-build.package}/bin/agent-image-build";
                LoadCredential = [
                  "imp-token:/var/lib/tank-cloud/host-secrets/agent-image-build/imp-token"
                ];
                TimeoutStartSec = "2h";
                StateDirectory = "agent-image-build";
                StateDirectoryMode = "0700";
                BindReadOnlyPaths = [ "${pkgs.glibc}/lib/ld-linux-x86-64.so.2:/lib64/ld-linux-x86-64.so.2" ];
                NoNewPrivileges = true;
                ProtectSystem = "full";
                PrivateTmp = true;
              };
            };
            timer = {
              wantedBy = [ "timers.target" ];
              timerConfig = {
                OnBootSec = "5min";
                OnUnitActiveSec = "5min";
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
                restartIfChanged
                serviceConfig
                ;
              unitConfig = { inherit (service.unitConfig) ConditionPathExists; };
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
            (buildModuleSystem ../modules/agent-image-build.nix { services.agent-image-build.enable = false; })
            .config;
        in
        ''
          assert_equal ${
            lib.escapeShellArg (
              builtins.toJSON {
                service = config.systemd.services ? agent-image-build;
                timer = config.systemd.timers ? agent-image-build;
              }
            )
          } '{"service":false,"timer":false}'
        '';
    }
    {
      title = "it builds the newest commit on main that changes images/agent, with the CLI from imp-host and the token in its environment, even when its mounts predate the imp-host container";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent origin/docs impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        older=$(git -C origin rev-parse HEAD)
        echo 'ARG ATC_VERSION=1.1.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.1.0"
        pin=$(git -C origin rev-parse HEAD)
        echo 'a note' > origin/docs/notes.md
        git -C origin add -A && git -C origin commit -q -m "add a note"
        head=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "agent-$(git -C origin rev-parse --short "$older")" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true}]' > impd/images.json
        printf '#!/bin/sh\necho stand-in impz\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        chmod 0755 impd/container/usr/local/bin/impz
        touch impd/stale-view
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "$image imp-build-cc check passed" > build/stdout

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: building $image from $pin
        agent-image-build: $image imp-build-cc check passed
        EOF
        diff -u /dev/null stderr
        jq -c . > expected <<EOF
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        ["container","inspect","--format","{{.Id}}","imp-host"]
        ["exec","imp-host","stat","-c","%a","/usr/local/bin/impz"]
        ["exec","imp-host","cat","/usr/local/bin/impz"]
        EOF
        diff -u expected impd/calls
        jq -S . > expected <<EOF
        {
          "argv": ["scripts/build-agent-image.ts", "$pin"],
          "cwd": "$PWD/state/cloud",
          "impURL": "http://127.0.0.1:7070",
          "impToken": "imp_fixture_build_token",
          "impz": "$PWD/state/bin/impz"
        }
        EOF
        jq -S . build/calls > actual
        diff -u expected actual
        diff -u impd/container/usr/local/bin/impz state/bin/impz
        # the copied CLI's mode
        assert_equal "$(stat -c %a state/bin/impz)" 755
        # the CLI directory
        assert_equal "$(ls -A state/bin)" impz
        # the commit the build runs from
        assert_equal "$(git -C state/cloud rev-parse HEAD)" "$head"
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it lists the images with the command of the impz that has create";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: ["agent"]}]' > impd/images.json
        touch impd/next-cli

        run_build

        assert_equal "$status" 0
        assert_equal "$(cat stdout)" "agent-image-build: impd holds $image, built from $pin; nothing to build"
        diff -u /dev/null stderr
        diff -u - impd/calls <<'EOF'
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","images","list"]
        EOF
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it builds a commit that lands on main after an earlier run, from the clone it keeps";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        jq -n --arg name "agent-$(git -C origin rev-parse --short HEAD)" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: ["agent"]}]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        run_build
        assert_equal "$status" 0
        echo 'ARG ATC_VERSION=1.1.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.1.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo "$image imp-build-cc check passed" > build/stdout

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: building $image from $pin
        agent-image-build: $image imp-build-cc check passed
        EOF
        diff -u /dev/null stderr
        # the build's argv
        assert_equal "$(jq -c .argv build/calls)" "[\"scripts/build-agent-image.ts\",\"$pin\"]"
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it builds nothing when impd holds the image of the newest commit that changes images/agent";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent origin/docs
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        echo 'a note' > origin/docs/notes.md
        git -C origin add -A && git -C origin commit -q -m "add a note"
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: ["agent"]}]' > impd/images.json
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: impd holds $image, built from $pin; nothing to build"
        diff -u /dev/null stderr
        # the podman calls
        diff -u - impd/calls <<'EOF'
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        EOF
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the copied CLI
        assert [ ! -e state/bin ]
        assert [ ! -L state/bin ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it moves the agent alias, without a build, when impd holds the pinned image of the newest commit without the alias";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: []}]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "$image alias moved" > build/stdout

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: moving the agent alias to $image
        agent-image-build: $image alias moved
        EOF
        diff -u /dev/null stderr
        # the call
        assert_equal "$(jq -c .argv build/calls)" "[\"scripts/promote-agent-image.ts\",\"$image\"]"
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it leaves the agent alias alone on a pinned image that only a switch pinned";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin home/.local/state/cloud
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: []}]' > impd/images.json
        jq -n --arg name "$image" '{configs: [], switchOnlyImages: [$name]}' > home/.local/state/cloud/agent-image-retention.json
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: impd holds $image, built from $pin; nothing to build
        EOF
        # no move and no build
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it records a failed move of the agent alias like a failed build, and names the file to remove";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true}]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo 1 > build/status

        run_build

        assert_equal "$status" 1
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: moving the agent alias to $image"
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: the move of the agent alias to $image from $pin failed with status 1: ; remove $PWD/state/failed/$pin to try it again"
        assert [ -f "state/failed/$pin" ]
        # the textfile metric
        assert_metric "$pin" 1
      '';
    }
    {
      title = "it builds and moves nothing when impd holds the image of the newest commit unpinned";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: false}]' > impd/images.json
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        assert_equal "$(cat stdout)" "agent-image-build: impd holds $image, built from $pin; nothing to build"
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it builds nothing and calls no podman when no commit on main changes images/agent";
      script = ''
        ${setupTest}
        mkdir -p origin/docs
        echo 'a note' > origin/docs/notes.md
        git -C origin add -A && git -C origin commit -q -m "add a note"
        echo '[]' > impd/images.json
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: no commit on main changes images/agent; nothing to build"
        diff -u /dev/null stderr
        # the podman calls
        assert [ ! -e impd/calls ]
        assert [ ! -L impd/calls ]
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the textfile metric
        assert [ ! -e textfile/agent_image_build.prom ]
        assert [ ! -L textfile/agent_image_build.prom ]
      '';
    }
    {
      title = "it records a failed build with its time, and fails the run, when imp-host kept its container";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "$image check failed; removed the image" > build/stdout
        echo 1 > build/status

        run_build

        assert_equal "$status" 1
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: building $image from $pin"
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: the build of $image from $pin failed with status 1: $image check failed; removed the image; remove $PWD/state/failed/$pin to build it again"
        # the failed build's time
        assert_within "$before" "$(date -u -d "$(cat "state/failed/$pin")" +%s)" "$after"
        # the failed builds
        assert_equal "$(ls state/failed)" "$pin"
        # the textfile metric
        assert_metric "$pin" 1
      '';
    }
    {
      title = "it counts a build that timed out with its time, writes no failed record, and fails the run";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo 75 > build/status

        run_build

        assert_equal "$status" 1
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: building $image from $pin"
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: the build of $image from $pin timed out, timeout 1 of 3: ; the next run builds $image again"
        jq -c . > expected <<EOF
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        ["container","inspect","--format","{{.Id}}","imp-host"]
        ["exec","imp-host","stat","-c","%a","/usr/local/bin/impz"]
        ["exec","imp-host","cat","/usr/local/bin/impz"]
        ["container","inspect","--format","{{.Id}}","imp-host"]
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        EOF
        diff -u expected impd/calls
        jq -S . > expected <<EOF
        {
          "argv": ["scripts/build-agent-image.ts", "$pin"],
          "cwd": "$PWD/state/cloud",
          "impURL": "http://127.0.0.1:7070",
          "impToken": "imp_fixture_build_token",
          "impz": "$PWD/state/bin/impz"
        }
        EOF
        jq -S . build/calls > actual
        diff -u expected actual
        # the timeout's time
        assert_within "$before" "$(date -u -d "$(cat "state/timed-out/$pin")" +%s)" "$after"
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it builds a commit again at the run after its build timed out, and reports no failure while the retry builds";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        mkdir -p state/timed-out
        echo 2026-01-02T03:04:05Z > "state/timed-out/$pin"
        echo "$PWD/textfile/agent_image_build.prom" > build/observe
        echo 75 > build/status

        run_build

        assert_equal "$status" 1
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: building $image from $pin"
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: the build of $image from $pin timed out, timeout 2 of 3: ; the next run builds $image again"
        jq -c . > expected <<EOF
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        ["container","inspect","--format","{{.Id}}","imp-host"]
        ["exec","imp-host","stat","-c","%a","/usr/local/bin/impz"]
        ["exec","imp-host","cat","/usr/local/bin/impz"]
        ["container","inspect","--format","{{.Id}}","imp-host"]
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        EOF
        diff -u expected impd/calls
        jq -S . > expected <<EOF
        {
          "argv": ["scripts/build-agent-image.ts", "$pin"],
          "cwd": "$PWD/state/cloud",
          "impURL": "http://127.0.0.1:7070",
          "impToken": "imp_fixture_build_token",
          "impz": "$PWD/state/bin/impz"
        }
        EOF
        jq -S . build/calls > actual
        diff -u expected actual
        # what the textfile held while the build ran
        assert_equal "$(grep '^agent_image_build_failed' build/observed)" "agent_image_build_failed{commit=\"$pin\"} 0"
        # the timeouts
        assert_equal "$(head -n 1 "state/timed-out/$pin")" 2026-01-02T03:04:05Z
        assert_equal "$(wc -l < "state/timed-out/$pin")" 2
        assert_within "$before" "$(date -u -d "$(tail -n 1 "state/timed-out/$pin")" +%s)" "$after"
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it records a failed build, and removes the timeouts, at the third timeout of a commit";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        mkdir -p state/timed-out
        printf '2026-01-02T03:04:05Z\n2026-01-02T03:54:05Z\n' > "state/timed-out/$pin"
        echo "$PWD/textfile/agent_image_build.prom" > build/observe
        echo 75 > build/status

        run_build

        assert_equal "$status" 1
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: building $image from $pin"
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: the build of $image from $pin timed out 3 times: ; remove $PWD/state/failed/$pin to build it again"
        # the failed build's time
        assert_within "$before" "$(date -u -d "$(cat "state/failed/$pin")" +%s)" "$after"
        # the timeouts
        assert [ ! -e "state/timed-out/$pin" ]
        # what the textfile held while the build ran
        assert_equal "$(grep '^agent_image_build_failed' build/observed)" "agent_image_build_failed{commit=\"$pin\"} 0"
        assert_metric "$pin" 1
      '';
    }
    {
      title = "it removes the timeouts of a commit whose build fails for another reason after a timeout";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        mkdir -p state/timed-out
        printf '2026-01-02T03:04:05Z\n2026-01-02T03:54:05Z\n' > "state/timed-out/$pin"
        echo "$image check failed; removed the image" > build/stdout
        echo 1 > build/status

        run_build

        assert_equal "$status" 1
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: building $image from $pin"
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: the build of $image from $pin failed with status 1: $image check failed; removed the image; remove $PWD/state/failed/$pin to build it again"
        # the failed build's time
        assert_within "$before" "$(date -u -d "$(cat "state/failed/$pin")" +%s)" "$after"
        # the timeouts
        assert [ ! -e "state/timed-out/$pin" ]
        assert_metric "$pin" 1
      '';
    }
    {
      title = "it removes the timeouts of a commit whose build passes after a timeout";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        mkdir -p state/timed-out
        echo 2026-01-02T03:04:05Z > "state/timed-out/$pin"
        echo "$image imp-build-cc check passed" > build/stdout

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: building $image from $pin
        agent-image-build: $image imp-build-cc check passed
        EOF
        diff -u /dev/null stderr
        # the timeouts
        assert [ ! -e "state/timed-out/$pin" ]
        # the failed builds
        assert [ ! -e state/failed ]
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it records a failed build, without a build, when impd holds the image unchecked after its build timed out";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        mkdir -p state/timed-out
        echo 2026-01-02T03:04:05Z > "state/timed-out/$pin"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: false}]' > impd/images.json

        run_build

        assert_equal "$status" 1
        diff -u /dev/null stdout
        # the script's stderr
        assert_equal "$(cat stderr)" "agent-image-build: impd holds $image from $pin unchecked after its build timed out; remove the image with impz images remove, or impz image rm before impz has that command, then remove $PWD/state/failed/$pin to build it again"
        # the build calls
        assert [ ! -e build/calls ]
        # the failed build's time
        assert_within "$before" "$(date -u -d "$(cat "state/failed/$pin")" +%s)" "$after"
        # the timeouts
        assert [ ! -e "state/timed-out/$pin" ]
        assert_metric "$pin" 1
      '';
    }
    {
      title = "it leaves no record and passes the run when the build fails while a switch recreates imp-host";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        printf 'c0ffee01\nc0ffee02\n' > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "$image build failed: impd closed the connection" > build/stdout
        echo 1 > build/status

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: building $image from $pin
        agent-image-build: the build of $image from $pin failed with status 1 while imp-host went from container c0ffee01 to c0ffee02; the next run builds $image again
        EOF
        diff -u /dev/null stderr
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric: no record stops the commit, so the build that started wrote 0
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it leaves no record and passes the run when the build fails while imp-host has no container";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        printf 'c0ffee01\n\n' > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "$image build failed: impd closed the connection" > build/stdout
        echo 1 > build/status

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: building $image from $pin
        agent-image-build: the build of $image from $pin failed with status 1 while imp-host went from container c0ffee01 to none; the next run builds $image again
        EOF
        diff -u /dev/null stderr
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric: no record stops the commit, so the build that started wrote 0
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it passes the run without a copy or a build when imp-host has no container once impd listed its images";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: imp-host went from the container that listed impd's images to none before the build of $image from $pin; the next run builds $image again"
        diff -u /dev/null stderr
        # the copied CLI
        assert [ ! -e state/bin ]
        assert [ ! -L state/bin ]
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert [ ! -e textfile/agent_image_build.prom ]
        assert [ ! -L textfile/agent_image_build.prom ]
      '';
    }
    {
      title = "it passes the run without a build when the copy of the CLI fails while imp-host loses its container";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf 'c0ffee01\n\n' > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: the copy of imp's CLI failed while imp-host went from container c0ffee01 to none; the next run builds $image again"
        # the script's stderr
        assert_equal "$(cat stderr)" "stat: cannot statx '/usr/local/bin/impz': No such file or directory"
        # the partial copy
        assert [ ! -e state/bin/impz.new ]
        assert [ ! -L state/bin/impz.new ]
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert [ ! -e textfile/agent_image_build.prom ]
        assert [ ! -L textfile/agent_image_build.prom ]
      '';
    }
    {
      title = "it fails the run without a record or a build when the copy of the CLI fails while imp-host keeps its container";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        echo '[]' > impd/images.json
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 1
        diff -u /dev/null stdout
        # the script's stderr
        assert_equal "$(cat stderr)" "stat: cannot statx '/usr/local/bin/impz': No such file or directory"
        # the partial copy
        assert [ ! -e state/bin/impz.new ]
        assert [ ! -L state/bin/impz.new ]
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert [ ! -e textfile/agent_image_build.prom ]
        assert [ ! -L textfile/agent_image_build.prom ]
      '';
    }
    {
      title = "it builds nothing for a commit whose build failed before, and names the file to remove";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent state/failed
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo 2026-01-02T03:04:05Z > "state/failed/$pin"
        mkdir -p state/timed-out
        echo 2026-01-02T02:04:05Z > "state/timed-out/$pin"

        run_build

        assert_equal "$status" 0
        # a count that a stopped run left beside the record
        assert [ ! -e "state/timed-out/$pin" ]
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: the build of $image from $pin failed at 2026-01-02T03:04:05Z; remove $PWD/state/failed/$pin to build it again"
        diff -u /dev/null stderr
        # the podman calls
        diff -u - impd/calls <<'EOF'
        ["exec","-e","HOME=/root","imp-host","impz","create","--help"]
        ["exec","-e","HOME=/root","imp-host","impz","image","ls","--json"]
        EOF
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the textfile metric
        assert_metric "$pin" 1
      '';
    }
    {
      title = "it reports no failed build for a commit with a failed record once the agent alias names its image";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent state/failed
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: ["agent"]}]' > impd/images.json
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo 2026-01-02T03:04:05Z > "state/failed/$pin"

        run_build

        assert_equal "$status" 0
        # the script's stdout
        assert_equal "$(cat stdout)" "agent-image-build: impd holds $image, built from $pin; nothing to build"
        diff -u /dev/null stderr
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the textfile metric
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it waits while imp-host is missing and then while impd refuses the call, printing each new error, then checks the images";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: ["agent"]}]' > impd/images.json
        echo 1 > impd/unreachable
        echo 1 > impd/unauthorized
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<EOF
        agent-image-build: waiting for impd, try 1: Error: no container with name or ID "imp-host" found: no such container
        agent-image-build: waiting for impd, try 2: impz: unauthorized: set IMP_TOKEN to the token from <IMP_DATA_DIR>/token, or run impz login <url>
        agent-image-build: impd holds $image, built from $pin; nothing to build
        EOF
        diff -u /dev/null stderr
        diff -u - sleep.log <<'EOF'
        ["5"]
        ["5"]
        EOF
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
      '';
    }
    {
      title = "it skips the run without a record or a build when imp-host does not answer in its tries";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        echo '[]' > impd/images.json
        echo 3 > impd/unreachable
        printf 'imp_fixture_build_token' > credentials/imp-token

        run_build

        assert_equal "$status" 0
        diff -u - stdout <<'EOF'
        agent-image-build: waiting for impd, try 1: Error: no container with name or ID "imp-host" found: no such container
        agent-image-build: impd listed no images after 3 tries: Error: no container with name or ID "imp-host" found: no such container; the next run tries again
        EOF
        diff -u /dev/null stderr
        # the podman calls
        assert_equal "$(wc -l < impd/calls)" 3
        # the pauses
        assert_equal "$(wc -l < sleep.log)" 2
        # the build calls
        assert [ ! -e build/calls ]
        assert [ ! -L build/calls ]
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        # the textfile metric
        assert [ ! -e textfile/agent_image_build.prom ]
        assert [ ! -L textfile/agent_image_build.prom ]
      '';
    }
    {
      title = "it reports a failed build until the build of a newer commit passes, and then reports that commit as not failed";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        broken=$(git -C origin rev-parse HEAD)
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "check failed" > build/stdout
        echo 1 > build/status
        run_build
        assert_equal "$status" 1
        assert_metric "$broken" 1

        # a later run skips the broken commit and keeps reporting it
        run_build
        assert_equal "$status" 0
        assert_metric "$broken" 1

        echo 'ARG ATC_VERSION=1.1.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.1.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo "$image imp-build-cc check passed" > build/stdout
        echo 0 > build/status

        run_build

        assert_equal "$status" 0
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it reports a commit whose record was removed as not failed while its retry builds, and as not failed once the retry passes";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        echo "check failed" > build/stdout
        echo 1 > build/status
        run_build
        assert_equal "$status" 1
        assert_metric "$pin" 1

        # the retry reads the metric while its build runs
        rm "state/failed/$pin"
        echo "$PWD/textfile/agent_image_build.prom" > build/observe
        echo "$image imp-build-aa check passed" > build/stdout
        echo 0 > build/status

        run_build

        assert_equal "$status" 0
        # what the textfile held while the build ran
        assert_equal "$(grep '^agent_image_build_failed' build/observed)" "agent_image_build_failed{commit=\"$pin\"} 0"
        assert_metric "$pin" 0
      '';
    }
    {
      title = "it leaves no record and reports no failed build when the script fails after the agent alias moved to the image";
      script = ''
        ${setupTest}
        mkdir -p origin/images/agent impd/container/usr/local/bin
        echo 'ARG ATC_VERSION=1.0.0' > origin/images/agent/Dockerfile
        git -C origin add -A && git -C origin commit -q -m "pin atc 1.0.0"
        pin=$(git -C origin rev-parse HEAD)
        image="agent-$(git -C origin rev-parse --short "$pin")"
        echo '[]' > impd/images.json
        printf '#!/bin/sh\n' > impd/container/usr/local/bin/impz
        echo c0ffee01 > impd/container-ids
        printf 'imp_fixture_build_token' > credentials/imp-token
        # the script moves the alias, then fails to unpin the old images
        jq -n --arg name "$image" \
          '[{id: "img-1", name: $name, ref: "", digest: "imp-build-aa", source: "build", createdAt: "2026-01-01T00:00:00.000Z", sizeBytes: 0, pinned: true, aliases: ["agent"]}]' > build/images-after
        echo "could not unpin an old image" > build/stdout
        echo 1 > build/status

        run_build

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "agent-image-build: the build of $image from $pin failed with status 1 after the agent alias moved to $image: could not unpin an old image"
        # the failed builds
        assert [ ! -e state/failed ]
        assert [ ! -L state/failed ]
        assert_metric "$pin" 0

        # a later run finds the image aliased
        run_build
        assert_equal "$status" 0
        assert_metric "$pin" 0
      '';
    }
  ];
in
pkgs.runCommand "agent-image-build-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.diffutils
      pkgs.git
      pkgs.jq
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    # fixed, so the modes the cases assert do not depend on the builder's umask
    umask 022
    ${buildRunCasesCommand "agent-image-build" (renderCases cases)}
    touch $out
  ''
