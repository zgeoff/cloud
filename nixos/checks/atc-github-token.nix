# Checks services.atc-daemon.githubAppToken: the minter's units, the daemon's git config, and the
# minter and credential helper scripts, run in the build sandbox. Each script case runs the script's
# own file with bash, on a PATH of a stand-in curl and the script's real tools, so no case reaches
# the network: the stand-in records its argv and its stdin, and answers with the case's status and
# body. Each case signs with a fixture key it generates, never a real one, and runs as a bun test
# in a fresh directory.
# Run: bun run test:nixos atc-github-token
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

  atc = pkgs.callPackage ../packages/atc.nix { };
  minterScript = ../modules/atc-github-token.sh;
  helperScript = ../modules/atc-git-credential.sh;

  # a valid services.atc-daemon with the token on
  system = buildModuleSystem ../modules/atc-daemon.nix {
    services.atc-daemon = {
      enable = true;
      package = atc;
      listen = "100.64.0.1:8415";
      tokenFile = "/run/fixture/gateway-token";
      targets.fixture = {
        provider = "imp";
        url = "http://127.0.0.1:7070";
      };
      principals.fixture-client.targets = [ "fixture" ];
      githubAppToken = {
        enable = true;
        appFile = "/run/fixture/github-app.json";
      };
    };
  };

  # A stand-in curl: it appends its argv as one JSON line to curl.log and its stdin to curl.stdin,
  # writes answer.json to the file after --output, and prints the status in http-status, as curl
  # prints %{http_code}. With curl-exit present it prints 000 and exits that status instead, as curl
  # does when no answer comes.
  stubCurl = pkgs.writeShellApplication {
    name = "curl";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.jq
    ];
    text = ''
      jq -cn '$ARGS.positional' --args -- "$@" >> curl.log
      cat >> curl.stdin
      if [ -e curl-exit ]; then
        echo "curl: ($(cat curl-exit)) stand-in failure" >&2
        printf 000
        exit "$(cat curl-exit)"
      fi
      output=
      while [ "$#" -gt 0 ]; do
        if [ "$1" = --output ]; then
          output="$2"
        fi
        shift
      done
      cp answer.json "$output"
      cat http-status
    '';
  };

  # the case's directories, a fixture key and App file, and run_minter, which runs the script
  # under env -i and records its exit status, stdout and stderr
  setupTest = ''
    mkdir bin creds tokens tmp
    ln -s ${lib.getExe stubCurl} bin/curl
    openssl genrsa -out key.pem 2048 2> /dev/null
    openssl rsa -in key.pem -pubout -out public.pem 2> /dev/null
    jq -n --rawfile key key.pem '{client_id: "Iv23fixture", installation_id: 4242, private_key: $key}' > creds/app
    echo 201 > http-status
    echo '{"token":"ghs_fixture.token-1","expires_at":"2099-01-01T00:00:00Z","permissions":{"contents":"read","metadata":"read"},"repository_selection":"all"}' > answer.json

    run_minter() {
      status=0
      env -i PATH="$PWD/bin:${pkgs.coreutils}/bin:${pkgs.jq}/bin:${pkgs.openssl}/bin" HOME="$PWD" \
        TMPDIR="$PWD/tmp" CREDENTIALS_DIRECTORY="$PWD/creds" TOKEN_DIR="$PWD/tokens" \
        API_URL=https://api.example.test \
        ${pkgs.bash}/bin/bash ${minterScript} > stdout 2> stderr || status=$?
    }
  '';

  # decodes base64url on stdin, padding it as base64 needs
  decodeBase64URL = ''
    decode_base64url() {
      local text
      text=$(tr -- '-_' '+/')
      while [ $(( ''${#text} % 4 )) -ne 0 ]; do
        text="$text="
      done
      printf '%s' "$text" | base64 -d
    }
  '';

  helperCase = ''
    mkdir run
    printf '%s\n' 'token_file=$PWD/run/token' | cat - ${helperScript} > helper
  '';

  cases = [
    {
      title = "it mints on a timer as a user of its own, skips while the App file is missing, and never holds the daemon";
      script =
        let
          config = system.config;
          service = config.systemd.services.atc-github-token;
          daemon = config.systemd.services.atc-daemon;
        in
        ''
          jq -S . > expected <<'EOF'
          ${builtins.toJSON {
            service = {
              description = "Mint the atc daemon's read-only GitHub token";
              unitConfig = {
                ConditionPathExists = "/run/fixture/github-app.json";
                Description = "Mint the atc daemon's read-only GitHub token";
                RequiresMountsFor = [ "/run/fixture/github-app.json" ];
              };
              environment = {
                TOKEN_DIR = "/run/atc-github-token";
                API_URL = "https://api.github.com";
              };
              serviceConfig = {
                Type = "oneshot";
                ExecStart = service.serviceConfig.ExecStart;
                User = "atc-github-token";
                Group = "atc-github-token";
                LoadCredential = [ "app:/run/fixture/github-app.json" ];
                TimeoutStartSec = "90s";
                UMask = "0077";
                ReadWritePaths = [ "/run/atc-github-token" ];
                PrivateTmp = true;
                NoNewPrivileges = true;
                ProtectSystem = "strict";
                ProtectHome = true;
                PrivateDevices = true;
                ProtectKernelTunables = true;
                ProtectKernelModules = true;
                ProtectKernelLogs = true;
                ProtectControlGroups = true;
                ProtectClock = true;
                ProtectHostname = true;
                RestrictNamespaces = true;
                RestrictRealtime = true;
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
                OnBootSec = "1min";
                OnCalendar = "*:0/15";
              };
            };
            tmpfiles = [ "d /run/atc-github-token 2750 atc-github-token atc -" ];
            user = {
              isSystemUser = true;
              group = "atc-github-token";
            };
            daemon = {
              after = [
                "network-online.target"
                "tailscaled.service"
              ];
              wants = [ "network-online.target" ];
              requires = [ ];
            };
          }}
          EOF

          jq -S . > actual <<'EOF'
          ${builtins.toJSON {
            service = {
              inherit (service)
                description
                unitConfig
                serviceConfig
                ;
              environment = removeAttrs service.environment [ "PATH" ];
            };
            timer = { inherit (config.systemd.timers.atc-github-token) wantedBy timerConfig; };
            # NixOS adds rules of its own, such as for /run/keys
            tmpfiles = lib.filter (lib.hasInfix "atc-github-token") config.systemd.tmpfiles.rules;
            user = { inherit (config.users.users.atc-github-token) isSystemUser group; };
            daemon = { inherit (daemon) after wants requires; };
          }}
          EOF

          diff -u expected actual
          # the minter wraps this file with its runtime tools
          grep -qF "$(tail -n 1 ${minterScript})" ${service.serviceConfig.ExecStart}
        '';
    }
    {
      title = "it points the daemon global git config at the credential helper for https://github.com alone, after dropping every other helper";
      script =
        let
          gitConfig = system.config.systemd.services.atc-daemon.environment.GIT_CONFIG_GLOBAL;
        in
        ''
          git config --file ${gitConfig} --list > actual
          helper=$(sed -n 's|^credential.https://github.com.helper=\(/nix/store/.*\)$|\1|p' actual)
          cat > expected <<EOF
          credential.https://github.com.helper=
          credential.https://github.com.helper=$helper
          EOF

          diff -u expected actual
          # the helper reads the minter's token file
          grep -qx 'token_file=/run/atc-github-token/token' "$helper"
        '';
    }
    {
      title = "it turns the token on for geoffcloud with the App file on the secrets bind and the GitHub API";
      script =
        let
          token = geoffcloud.config.services.atc-daemon.githubAppToken;
        in
        ''
          assert_equal '${builtins.toJSON token}' '{"apiURL":"https://api.github.com","appFile":"/var/lib/atc-daemon-secrets/github-app.json","enable":true}'
        '';
    }
    {
      title = "it publishes the token mode 0440 after asking for contents and metadata read with a JWT that the App key signs, sent on stdin alone";
      script = ''
        ${setupTest}
        ${decodeBase64URL}
        before=$(date +%s)

        run_minter

        assert_equal "$status" 0
        assert_equal "$(cat stdout)" "atc-github-token: published a token that expires at 2099-01-01T00:00:00Z"
        diff -u /dev/null stderr
        assert_equal "$(cat tokens/token)" "ghs_fixture.token-1"
        assert_equal "$(stat -c %a tokens/token)" 440
        assert_equal "$(ls -A tokens)" token
        assert_equal "$(ls -A tmp)" ""
        jq -cn '$ARGS.positional' --args -- --disable --silent --show-error --proto =https --connect-timeout 10 \
          --max-time 30 --header @- --header 'Accept: application/vnd.github+json' \
          --header 'Content-Type: application/json' --header 'X-GitHub-Api-Version: 2022-11-28' \
          --data '{"permissions":{"contents":"read","metadata":"read"}}' --output OUTPUT \
          --write-out '%{http_code}' https://api.example.test/app/installations/4242/access_tokens > expected
        jq -c '.[index("--output") + 1] = "OUTPUT"' curl.log > actual
        diff -u expected actual

        jwt=$(sed -n 's/^Authorization: Bearer \(.*\)$/\1/p' curl.stdin)
        assert_equal "$(wc -l < curl.stdin)" 1
        IFS=. read -r header payload signature <<< "$jwt"
        printf '%s' "$signature" | decode_base64url > signature.bin
        printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -verify public.pem -signature signature.bin
        assert_equal "$(printf '%s' "$header" | decode_base64url)" '{"alg":"RS256","typ":"JWT"}'
        printf '%s' "$payload" | decode_base64url > payload.json
        assert_equal "$(jq -r .iss payload.json)" Iv23fixture
        assert_equal "$(jq '.exp - .iat' payload.json)" 600
        assert_within "$((before - 60))" "$(jq .iat payload.json)" "$(($(date +%s) - 60))"
      '';
    }
    {
      title = "it keeps the token in use and logs only the status when GitHub refuses the request";
      script = ''
        ${setupTest}
        echo old > tokens/token
        echo 401 > http-status
        echo '{"message":"echoed-request-body","documentation_url":"https://docs.github.com/rest"}' > answer.json

        run_minter

        assert_equal "$status" 1
        diff -u /dev/null stdout
        assert_equal "$(cat stderr)" "atc-github-token: GitHub answered the token request with HTTP 401"
        assert_equal "$(cat tokens/token)" old
        assert_equal "$(ls -A tokens)" token
      '';
    }
    {
      title = "it publishes nothing when GitHub grants any other permissions than contents and metadata read";
      script = ''
        ${setupTest}
        echo old > tokens/token
        echo '{"token":"ghs_fixture.token-1","expires_at":"2099-01-01T00:00:00Z","permissions":{"contents":"write","metadata":"read"}}' > answer.json

        run_minter

        assert_equal "$status" 1
        diff -u /dev/null stdout
        assert_equal "$(cat stderr)" "atc-github-token: GitHub granted other permissions than contents and metadata read; nothing published"
        assert_equal "$(cat tokens/token)" old
        assert_equal "$(ls -A tokens)" token
      '';
    }
    {
      title = "it publishes nothing when the answer holds no token";
      script = ''
        ${setupTest}
        echo '{"expires_at":"2099-01-01T00:00:00Z","permissions":{"contents":"read","metadata":"read"}}' > answer.json

        run_minter

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "atc-github-token: the answer holds no token; nothing published"
        assert_equal "$(ls -A tokens)" ""
      '';
    }
    {
      title = "it publishes nothing when the answer is more than one JSON object";
      script = ''
        ${setupTest}
        echo old > tokens/token
        printf '%s\n%s\n' '{"token":"ghs_fixture.write","permissions":{"contents":"write","metadata":"read"}}' \
          '{"token":"ghs_fixture.read","expires_at":"2099-01-01T00:00:00Z","permissions":{"contents":"read","metadata":"read"}}' > answer.json

        run_minter

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "atc-github-token: the answer is not one JSON object; nothing published"
        assert_equal "$(cat tokens/token)" old
      '';
    }
    {
      title = "it publishes nothing when the token has expired or the answer holds no expiry";
      script = ''
        ${setupTest}
        echo old > tokens/token
        echo '{"token":"ghs_fixture.token-1","expires_at":"2000-01-01T00:00:00Z","permissions":{"contents":"read","metadata":"read"}}' > answer.json

        run_minter

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "atc-github-token: the answer holds an expired token; nothing published"
        assert_equal "$(cat tokens/token)" old

        echo '{"token":"ghs_fixture.token-1","expires_at":"soon","permissions":{"contents":"read","metadata":"read"}}' > answer.json

        run_minter

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "atc-github-token: the answer holds no expiry; nothing published"
        assert_equal "$(cat tokens/token)" old
      '';
    }
    {
      title = "it keeps the token in use and names the curl status when the request gets no answer";
      script = ''
        ${setupTest}
        echo old > tokens/token
        echo 28 > curl-exit

        run_minter

        assert_equal "$status" 1
        diff -u /dev/null stdout
        assert_equal "$(cat stderr)" "curl: (28) stand-in failure
        atc-github-token: the token request failed: curl exited 28"
        assert_equal "$(cat tokens/token)" old
      '';
    }
    {
      title = "it asks GitHub nothing when the App file holds no client ID";
      script = ''
        ${setupTest}
        jq 'del(.client_id)' creds/app > app && mv app creds/app

        run_minter

        assert_equal "$status" 1
        assert_equal "$(cat stderr)" "atc-github-token: the App file holds no client_id"
        assert [ ! -e curl.log ]
      '';
    }
    {
      title = "it hands git the published token as an installation token on get";
      script = ''
        ${helperCase}
        echo ghs_fixture.token-1 > run/token

        printf 'protocol=https\nhost=github.com\n\n' > request
        ${pkgs.bash}/bin/bash helper get < request > actual

        printf 'username=x-access-token\npassword=ghs_fixture.token-1\n' > expected
        diff -u expected actual
      '';
    }
    {
      title = "it answers git nothing with no token published or an empty one";
      script = ''
        ${helperCase}
        printf 'protocol=https\nhost=github.com\n\n' > request
        ${pkgs.bash}/bin/bash helper get < request > missing
        touch run/token
        ${pkgs.bash}/bin/bash helper get < request > empty

        diff -u /dev/null missing
        diff -u /dev/null empty
      '';
    }
    {
      title = "it stores and erases nothing";
      script = ''
        ${helperCase}
        echo ghs_fixture.token-1 > run/token

        printf 'protocol=https\nhost=github.com\npassword=other\n\n' > request
        ${pkgs.bash}/bin/bash helper store < request > stored
        printf 'protocol=https\nhost=github.com\n\n' > request
        ${pkgs.bash}/bin/bash helper erase < request > erased

        diff -u /dev/null stored
        diff -u /dev/null erased
        assert_equal "$(cat run/token)" ghs_fixture.token-1
      '';
    }
  ];
in
pkgs.runCommand "atc-github-token-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.diffutils
      pkgs.git
      pkgs.gnused
      pkgs.gnugrep
      pkgs.jq
      pkgs.openssl
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    # fixed, so the modes the cases assert do not depend on the builder's umask
    umask 022
    ${buildRunCasesCommand "atc-github-token" (renderCases cases)}
    touch $out
  ''
