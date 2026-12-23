# atc's daemon on a cloud host, for the atc gateway to dial (docs/architecture/compute/coding-sessions.md#gateway-and-daemon).
# It runs `atc daemon --listen <addr> --token-file <credential>`: a gateway presents the
# token, and `principals` decides which execution targets each client reaches. Off by
# default; geoffcloud enables it. Enabling it opens a listener and needs approval.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.atc-daemon;
  topology = import ../topology.nix;
  json = pkgs.formats.json { };
  home = "/var/lib/atc-daemon";

  # atc reads $HOME/.config/atc/config.json; this daemon sets only its targets, principals,
  # agents, auth profiles and workspaces there
  configFile = json.generate "atc-daemon-config.json" (
    {
      inherit (cfg) targets;
      principals = lib.mapAttrs (_: principal: { inherit (principal) targets; }) cfg.principals;
    }
    // lib.optionalAttrs (cfg.defaultTarget != null) { inherit (cfg) defaultTarget; }
    // lib.optionalAttrs (cfg.agents != null) { inherit (cfg) agents; }
    // lib.optionalAttrs (cfg.authProfiles != { }) { inherit (cfg) authProfiles; }
    // lib.optionalAttrs (cfg.workspaces != { }) { inherit (cfg) workspaces; }
  );

  # links the store's config where atc looks; atc writes a default config only when
  # none exists, so it leaves the link alone
  linkConfig = pkgs.writeShellScript "atc-daemon-link-config" ''
    set -eu
    mkdir -p ${home}/.config/atc
    ln -sfn ${configFile} ${home}/.config/atc/config.json
  '';

  # atc refuses a --token-file that another user owns or that its group or others may open, and
  # systemd's copy of a credential belongs to root. So before the daemon starts, this script copies
  # the gateway-token credential, as the service user, into the runtime directory: tmpfs, mode 0700,
  # which systemd removes when the service stops.
  stagedTokenFile = "/run/atc-daemon/gateway-token";
  stageGatewayToken = pkgs.writeShellScript "atc-daemon-stage-gateway-token" ''
    set -eu
    umask 077
    install -m 0600 "$CREDENTIALS_DIRECTORY/gateway-token" ${stagedTokenFile}
  '';

  # Copies atc's database before the first start of each atc version, and puts a copy back
  # (docs/architecture/data/backup-and-recovery.md#the-atc-daemons-database). The save runs before each
  # start of the daemon. A rollback runs the tool of the system it leaves, from sw/bin
  # (scripts/host/activate-system.sh). A check sets the variables to paths of its own.
  databaseTool = pkgs.writeShellApplication {
    name = "atc-daemon-database";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.findutils
      pkgs.sqlite
      pkgs.systemd
      pkgs.util-linux
    ];
    text = ''
      STATE_DIR=''${STATE_DIR:-${home}/.local/state/atc}
      COPIES_DIR=''${COPIES_DIR:-${home}/database-copies}
      VERSION=''${VERSION:-${lib.getVersion cfg.package}}
      KEEP=''${KEEP:-3}
      CURRENT_SYSTEM=''${CURRENT_SYSTEM:-/run/current-system}
    ''
    + builtins.readFile ./atc-daemon-database.sh;
  };

  # Starts atc with each environment credential in its variable. For each entry the wrapper reads
  # systemd's copy of the file from $CREDENTIALS_DIRECTORY, drops the trailing newline, and exports
  # it. It holds the value in no shell variable of its own, so no configured name can collide with one. It names a missing or empty credential in its message and never prints a value. Wrapping
  # only when entries exist leaves the command line alone otherwise.
  atcCommand = [
    "${cfg.package}/bin/atc"
    "daemon"
    "--listen"
    cfg.listen
    "--token-file"
    stagedTokenFile
  ];
  credentialName = variable: "env-${variable}";
  envWrapper = pkgs.writeShellScript "atc-daemon-start" ''
    set -eu
    ${
      lib.concatStrings (
        lib.mapAttrsToList (variable: _: ''
          if [ -z "$(cat "$CREDENTIALS_DIRECTORY/${credentialName variable}" 2>/dev/null)" ]; then
            echo "atc-daemon: credential ${credentialName variable} (for ${variable}) is missing or empty" >&2
            exit 1
          fi
          export ${variable}="$(cat "$CREDENTIALS_DIRECTORY/${credentialName variable}")"
        '') cfg.environmentCredentials
      )
    }exec "$@"
  '';

  # systemd fails a start with a bare "Failed to set up credentials" when a LoadCredential file is
  # missing, and names no credential. So this check unit runs first, as root, and names it.
  checkEnvCredentials = pkgs.writeShellScript "atc-daemon-check-env-credentials" ''
    set -u
    status=0
    ${
      lib.concatStrings (
        lib.mapAttrsToList (variable: file: ''
          if [ ! -s ${lib.escapeShellArg file} ]; then
            echo "atc-daemon: credential ${credentialName variable} (for ${variable}) is missing or empty: ${file}" >&2
            status=1
          fi
        '') cfg.environmentCredentials
      )
    }exit "$status"
  '';

  # each clone credential the workspaces settings list that no environment credential sets, so
  # atc would allow a variable the daemon never holds
  unsetGitCredentials = lib.filter (name: !(cfg.environmentCredentials ? ${name})) (
    lib.attrNames (cfg.workspaces.gitCredentials or { })
  );

  # each auth profile that an agent or one of its MCP servers selects and the config does not
  # define
  unknownProfiles = lib.concatLists (
    lib.mapAttrsToList (
      id: agent:
      let
        selected =
          map (profile: {
            from = id;
            inherit profile;
          }) (agent.auth.profiles or [ ])
          ++ lib.mapAttrsToList (server: options: {
            from = "${id} mcpServers.${server}";
            profile = options.profile or "";
          }) (agent.auth.mcpServers or { });
      in
      map (each: "${each.from} -> ${each.profile}") (
        lib.filter (each: !(cfg.authProfiles ? ${each.profile})) selected
      )
    ) (if cfg.agents == null then { } else cfg.agents)
  );

  invalidVariableNames = lib.filter (
    variable: builtins.match "[A-Za-z_][A-Za-z0-9_]*" variable == null
  ) (lib.attrNames cfg.environmentCredentials);

  # The read-only GitHub token of the daemon's own git (docs/architecture/compute/git-clone-sources.md):
  # atc runs git on this host to look up a git workspace's ref, and to clone a repo that the imp
  # cannot clone itself, and that git reads no credential for a spawn without a credentialRef. A
  # timer mints an installation token of a GitHub App into tokenDirectory, and a credential helper
  # in the daemon's global git config hands it to git for https://github.com at each call, so a new
  # token needs no daemon restart.
  appToken = cfg.githubAppToken;
  tokenDirectory = "/run/atc-github-token";
  appTokenMinter = pkgs.writeShellApplication {
    name = "atc-github-token";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.curl
      pkgs.jq
      pkgs.openssl
    ];
    text = builtins.readFile ./atc-github-token.sh;
  };
  credentialHelper = pkgs.writeShellApplication {
    name = "atc-git-credential";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      token_file=${tokenDirectory}/token
    ''
    + builtins.readFile ./atc-git-credential.sh;
  };
  # the empty helper drops any helper a config read earlier set, such as the system's
  gitConfig = pkgs.writeText "atc-daemon.gitconfig" ''
    [credential "https://github.com"]
    helper =
    helper = ${lib.getExe credentialHelper}
  '';

  # each grant that names a target the config does not define
  unknownGrants = lib.concatLists (
    lib.mapAttrsToList (
      id: principal:
      map (target: "${id} -> ${target}") (
        lib.filter (target: !(cfg.targets ? ${target})) principal.targets
      )
    ) cfg.principals
  );
in
{
  options.services.atc-daemon = {
    enable = lib.mkEnableOption "atc's daemon, reached by the atc gateway";

    package = lib.mkOption {
      type = lib.types.package;
      description = ''
        A package whose bin/atc is a pinned atc release, byte-identical and unpatched: an
        imp target copies it into each guest. The service binds glibc's loader at
        /lib64/ld-linux-x86-64.so.2 for it.
      '';
    };

    listen = lib.mkOption {
      type = lib.types.str;
      example = "${topology.tailnet.nodes.geoffcloud.address}:${toString topology.atc.daemonPort}";
      description = ''
        The host:port the daemon listens on for gateways: the host's tailnet address and
        atc's daemon port. Passed as --listen, always together with --token-file.
      '';
    };

    tokenFile = lib.mkOption {
      type = lib.types.str;
      example = "/var/lib/atc-daemon-secrets/gateway-token";
      description = ''
        A root-only file holding the bearer tokens a gateway may present: one, or two during
        a rotation, one per line, each at least 32 bytes. It is passed in with systemd
        LoadCredential as `gateway-token`, so the service user never reads the file itself.
        When the service starts, systemd copies the file, and the service copies that credential
        to ${stagedTokenFile}, owned by the service user with mode 0600, as atc's --token-file
        needs. So after a rotation run `systemctl restart atc-daemon`: SIGHUP rereads only that
        copy, not this file.
      '';
    };

    impTokenFile = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "/var/lib/atc-daemon-secrets/imp-token";
      description = ''
        impd's named token for the daemon (scope manage, imps harness-*), passed in with
        LoadCredential as `imp-token`. An imp target reads it at
        /run/credentials/atc-daemon.service/imp-token. As with tokenFile, a new token reaches
        the daemon only after `systemctl restart atc-daemon`.
      '';
    };

    environmentCredentials = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      example = {
        ATC_GIT_CLONE_TOKEN = "/var/lib/atc-daemon-secrets/git-clone-token";
      };
      description = ''
        Environment variables for the daemon process, each set from a root-only file: the name of
        the variable maps to the file. Each file is passed in with LoadCredential as
        `env-<name>`, and a small wrapper reads it into the variable before it starts atc, so the
        value is never in the unit, the store or the journal. A trailing newline is dropped. A check unit
        that runs before each start names the credential, never its value, when a file is missing or
        empty, because systemd itself fails a missing file without a name; the wrapper checks again.
        atc withholds a variable it reads this way from the harnesses it starts. As with tokenFile,
        a new value reaches the daemon only after `systemctl restart atc-daemon`.
      '';
    };

    targets = lib.mkOption {
      type = lib.types.attrsOf json.type;
      example = lib.literalExpression ''
        {
          geoffcloud = {
            provider = "imp";
            url = "http://127.0.0.1:${toString topology.imp.apiPort}";
            tokenFile = "/run/credentials/atc-daemon.service/imp-token";
            impPrefix = "harness-";
          };
        }
      '';
      description = "atc's execution targets by name, each a provider and its options, as config.json takes them.";
    };

    defaultTarget = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "The target a spawn without one runs on; null leaves it to atc.";
    };

    agents = lib.mkOption {
      type = lib.types.nullOr (lib.types.attrsOf json.type);
      default = null;
      example = {
        claude = { };
        codex = { };
      };
      description = ''
        The agents atc offers, keyed by agent id, each as config.json's `agents` takes it. null
        leaves the key out, for atc's default; `{ }` offers no agent, so every spawn fails.
      '';
    };

    authProfiles = lib.mkOption {
      type = lib.types.attrsOf json.type;
      default = { };
      example = {
        github = {
          secret = "github-imp-agents";
          kind = "github";
        };
      };
      description = ''
        The credential profiles an agent's `auth` selects, keyed by profile name, as config.json's
        `authProfiles` takes them. Each names a secret that impd holds, never its value, and impd's
        broker adds the credential on the way out of the imp. The daemon's impd token must list each
        secret as grantable. `{ }` leaves the key out.
      '';
    };

    workspaces = lib.mkOption {
      type = json.type;
      default = { };
      example = {
        gitCredentials.ATC_GIT_CLONE_TOKEN.hosts = [ "github.com" ];
      };
      description = ''
        The workspaces settings, as config.json's `workspaces` takes them. `gitCredentials` lists
        each variable of environmentCredentials that a spawn's credentialRef may name, with the
        hosts its value may go to; atc refuses a credentialRef it does not list. `{ }` leaves the
        key out.
      '';
    };

    githubAppToken = {
      enable = lib.mkEnableOption ''
        a read-only installation token of a GitHub App for the daemon's own git: a timer mints one
        every 15 minutes into ${tokenDirectory}/token, which only the atc group reads, and a
        credential helper in the daemon's global git config hands it to git for https://github.com.
        The daemon never waits on the minter, so a missing key or a GitHub outage leaves every
        public repo working
      '';

      appFile = lib.mkOption {
        type = lib.types.str;
        example = "/var/lib/atc-daemon-secrets/github-app.json";
        description = ''
          A root-only JSON file with the App's client_id, installation_id and private_key, passed in
          with LoadCredential as `app`. The minter skips each run while the file is missing.
        '';
      };

      apiURL = lib.mkOption {
        type = lib.types.str;
        default = "https://api.github.com";
        description = "GitHub's API, which the minter asks for each token: a check's stand-in sets another.";
      };
    };

    principals = lib.mkOption {
      type = lib.types.attrsOf (
        lib.types.submodule {
          options.targets = lib.mkOption {
            type = lib.types.listOf lib.types.str;
            description = "The targets this client may use.";
          };
        }
      );
      example = {
        "<client-id>".targets = [ "geoffcloud" ];
      };
      description = ''
        The targets each client may use, keyed by the client ID the gateway forwards. With
        principals set, atc grants a client it does not list no target, so the daemon never
        falls back to running sessions on the host itself.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = invalidVariableNames == [ ];
        message = "services.atc-daemon.environmentCredentials names variables that are not valid environment variable names (^[A-Za-z_][A-Za-z0-9_]*$): ${lib.concatStringsSep ", " invalidVariableNames}";
      }
      {
        assertion = unknownGrants == [ ];
        message = "services.atc-daemon.principals grants targets that services.atc-daemon.targets does not define: ${lib.concatStringsSep ", " unknownGrants}";
      }
      {
        assertion = unknownProfiles == [ ];
        message = "services.atc-daemon.agents select auth profiles that services.atc-daemon.authProfiles does not define: ${lib.concatStringsSep ", " unknownProfiles}";
      }
      {
        assertion = unsetGitCredentials == [ ];
        message = "services.atc-daemon.workspaces.gitCredentials lists variables that services.atc-daemon.environmentCredentials does not set: ${lib.concatStringsSep ", " unsetGitCredentials}";
      }
      {
        assertion = cfg.defaultTarget == null || cfg.targets ? ${cfg.defaultTarget};
        message = "services.atc-daemon.defaultTarget must name one of services.atc-daemon.targets";
      }
    ];

    users.users.atc = {
      isSystemUser = true;
      group = "atc";
      inherit home;
    };
    users.groups.atc = { };

    environment.systemPackages = [ databaseTool ];

    systemd.services.atc-daemon-env-credentials = lib.mkIf (cfg.environmentCredentials != { }) {
      description = "Check the atc daemon's environment credential files";
      # the credential files may live on a mount that is absent, as in the lost-disk boot: the
      # daemon's own LoadCredential adds this dependency, and the check needs it too, so a missing
      # mount stops the check's job where it would run and fail
      unitConfig.RequiresMountsFor = lib.attrValues cfg.environmentCredentials;
      # no RemainAfterExit: the check runs again at each start of the daemon
      serviceConfig = {
        Type = "oneshot";
        ExecStart = checkEnvCredentials;
      };
    };

    systemd.services.atc-daemon = {
      description = "atc daemon";
      wantedBy = [ "multi-user.target" ];
      after = [
        "network-online.target"
        "tailscaled.service"
      ]
      ++ lib.optional (cfg.environmentCredentials != { }) "atc-daemon-env-credentials.service";
      wants = [ "network-online.target" ];
      requires = lib.optional (cfg.environmentCredentials != { }) "atc-daemon-env-credentials.service";
      # atc runs git on this host to resolve a git workspace's ref before an imp clones it. For a
      # git source with a credential, it clones here and uploads the workspace to the imp with tar.
      path = [
        pkgs.git
        pkgs.gnutar
      ];
      environment = {
        HOME = home;
        XDG_RUNTIME_DIR = "/run/atc-daemon";
      }
      // lib.optionalAttrs appToken.enable { GIT_CONFIG_GLOBAL = "${gitConfig}"; };
      restartTriggers = [ configFile ];
      serviceConfig = {
        ExecStartPre = [
          linkConfig
          stageGatewayToken
          "${lib.getExe databaseTool} save"
        ];

        ExecStart = lib.escapeShellArgs (
          lib.optional (cfg.environmentCredentials != { }) envWrapper ++ atcCommand
        );
        User = "atc";
        Group = "atc";
        StateDirectory = "atc-daemon";
        StateDirectoryMode = "0700";
        RuntimeDirectory = "atc-daemon";
        RuntimeDirectoryMode = "0700";
        # the release binary asks for the standard loader, which NixOS has nowhere else
        BindReadOnlyPaths = [ "${pkgs.glibc}/lib/ld-linux-x86-64.so.2:/lib64/ld-linux-x86-64.so.2" ];
        LoadCredential = [
          "gateway-token:${cfg.tokenFile}"
        ]
        ++ lib.optional (cfg.impTokenFile != null) "imp-token:${cfg.impTokenFile}"
        ++ lib.mapAttrsToList (
          variable: file: "${credentialName variable}:${file}"
        ) cfg.environmentCredentials;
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
    };

    users.users.atc-github-token = lib.mkIf appToken.enable {
      isSystemUser = true;
      group = "atc-github-token";
    };
    users.groups.atc-github-token = lib.mkIf appToken.enable { };

    # setgid, so each token file the minter writes takes the atc group
    systemd.tmpfiles.rules = lib.optional appToken.enable "d ${tokenDirectory} 2750 atc-github-token atc -";

    systemd.services.atc-github-token = lib.mkIf appToken.enable {
      description = "Mint the atc daemon's read-only GitHub token";
      unitConfig = {
        # a skipped run is no failure, so a host without the key switches and boots clean
        ConditionPathExists = appToken.appFile;
        RequiresMountsFor = [ appToken.appFile ];
      };
      environment = {
        TOKEN_DIR = tokenDirectory;
        API_URL = appToken.apiURL;
      };
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe appTokenMinter;
        User = "atc-github-token";
        Group = "atc-github-token";
        LoadCredential = [ "app:${appToken.appFile}" ];
        TimeoutStartSec = "90s";
        UMask = "0077";
        ReadWritePaths = [ tokenDirectory ];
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

    # a token lives an hour, so a run every 15 minutes leaves three retries before the one in use
    # expires
    systemd.timers.atc-github-token = lib.mkIf appToken.enable {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "1min";
        OnCalendar = "*:0/15";
      };
    };
  };
}
