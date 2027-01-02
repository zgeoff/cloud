# Evaluates geoffcloud-home, the server at the owner's home, and checks its name, who can reach it,
# that imps can't reach the home network, how it splits memory, its drives, what it mirrors, what the
# PC's key may run, and that its impd shares no name, domain or backup with geoffcloud's. It builds nothing of the host.
# Run: bun run test:nixos geoffcloud-home-eval
{
  pkgs,
  geoffcloudHome,
  geoffcloud,
}:
let
  inherit (pkgs) lib;
  config = geoffcloudHome.config;
  imp = config.services.imp;

  # a store path's hash changes with each build, and its name still says which program it is
  withoutStoreHashes =
    text:
    lib.concatStringsSep "<store>/" (
      builtins.filter builtins.isString (
        builtins.split "/nix/store/[a-z0-9]{32}-" (builtins.unsafeDiscardStringContext text)
      )
    );

  failures = lib.runTests {
    testCollectsHostMetricsAndLogs = {
      expr = {
        inherit (config.services.prometheus.exporters.node) enable listenAddress port;
        inherit (config.services.nvme-health) driveCount;
        journal = config.services.alloy.enable;
        writers = map (name: config.services.${name}.textfileDir) [
          "impd-local-health"
          "host-cgroup-cpu"
          "boxxy-skills"
          "agent-image-build"
        ];
      };
      expected = {
        enable = true;
        listenAddress = "100.77.108.100";
        port = 9100;
        driveCount = 2;
        journal = true;
        writers = lib.replicate 4 "/var/lib/node-exporter/textfile";
      };
    };
    testHasItsOwnNameAndHostID = {
      expr = { inherit (config.networking) hostName hostId; };
      expected = {
        hostName = "geoffcloud-home";
        hostId = "c7d4190e";
      };
    };
    testOpensOnlySSHAndTailscaleToTheHomeNetwork = {
      expr = {
        inherit (config.networking.firewall)
          enable
          allowedTCPPorts
          allowedUDPPorts
          trustedInterfaces
          ;
        lan = {
          inherit (config.networking.firewall.interfaces.lan0) allowedTCPPorts allowedUDPPorts;
        };
        inherit (config.networking.nftables) flushRuleset;
      };
      expected = {
        enable = true;
        allowedTCPPorts = [ ];
        allowedUDPPorts = [ ];
        trustedInterfaces = [
          "tailscale0"
          "lo"
        ];
        lan = {
          allowedTCPPorts = [ 22 ];
          allowedUDPPorts = [ 41641 ];
        };
        flushRuleset = false;
      };
    };
    testAdvertisesATagOfItsOwnAndTurnsTailscaleSSHOn = {
      expr = {
        inherit (config.services.tailscale) extraUpFlags extraSetFlags;
      };
      expected = {
        extraUpFlags = [ "--advertise-tags=tag:cloud-home" ];
        extraSetFlags = [ "--ssh" ];
      };
    };
    testListensForTheKeysThatRunOneCommandBesideTailscaleSSH = {
      expr = config.services.openssh.ports;
      expected = [
        22
        2222
      ];
    };
    testHoldsImpdsDatabaseTools = {
      expr = builtins.filter (lib.hasPrefix "impd-db-tools") (
        map lib.getName config.environment.systemPackages
      );
      expected = [ "impd-db-tools" ];
    };
    testAllowsSSHByKeyOnly = {
      expr = {
        inherit (config.services.openssh.settings)
          PasswordAuthentication
          KbdInteractiveAuthentication
          PermitRootLogin
          ;
        keys = map baseNameOf config.users.users.root.openssh.authorizedKeys.keyFiles;
      };
      expected = {
        PasswordAuthentication = false;
        KbdInteractiveAuthentication = false;
        PermitRootLogin = "prohibit-password";
        keys = [
          "zgeoff-agent.pub"
          "owner.pub"
        ];
      };
    };
    testIgnoresATapOnThePowerButton = {
      expr = config.services.logind.settings.Login.HandlePowerKey;
      expected = "ignore";
    };
    testKeepsImpsOffTheHomeNetwork = {
      expr = config.networking.nftables.tables.home-network.content;
      expected = ''
        chain forward {
          type filter hook forward priority filter - 10; policy accept;
          iifname "podman*" oifname "lan0" ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } drop
        }
      '';
    };
    testSplitsMemoryBetweenImpsAndTheZFSCache = {
      expr = {
        hugePages = config.boot.kernel.sysctl."vm.nr_hugepages";
        inherit (imp) ramBudgetMiB;
        inherit (imp.zfs) arcMaxMiB;
        arcAtBoot = builtins.filter (lib.hasPrefix "zfs.zfs_arc_max=") config.boot.kernelParams;
      };
      expected = {
        hugePages = 18432;
        ramBudgetMiB = 40960;
        arcMaxMiB = 8192;
        arcAtBoot = [ "zfs.zfs_arc_max=8589934592" ];
      };
    };
    testRunsAnImpdOfItsOwn = {
      expr = {
        inherit (imp.settings) IMP_TAILSCALE_HOSTNAME IMP_IDENTITY_ISSUER;
        sharesTheImage = imp.image == geoffcloud.config.services.imp.image;
        sharesAName =
          imp.settings.IMP_TAILSCALE_HOSTNAME
          == geoffcloud.config.services.imp.settings.IMP_TAILSCALE_HOSTNAME;
        hasADomain = imp.settings ? IMP_DOMAIN;
        backup = {
          inherit (imp) backupPasswordFile environmentFile;
          repository = imp.settings.IMP_BACKUP_REPOSITORY or null;
        };
      };
      expected = {
        IMP_TAILSCALE_HOSTNAME = "imp-geoffcloud-home";
        IMP_IDENTITY_ISSUER = "geoffcloud-home";
        sharesTheImage = true;
        sharesAName = false;
        hasADomain = false;
        backup = {
          backupPasswordFile = null;
          environmentFile = null;
          repository = null;
        };
      };
    };
    testRunsAnAtcDaemonOfItsOwnOnTheTailnetAlone = {
      expr = {
        inherit (config.services.atc-daemon) listen defaultTarget;
        targets = lib.mapAttrs (_: target: target.url) config.services.atc-daemon.targets;
        sharesTheRelease =
          config.services.atc-daemon.package == geoffcloud.config.services.atc-daemon.package;
        # an agent that runs on the host itself would hold the host's reach
        principals = lib.mapAttrs (_: principal: principal.targets) config.services.atc-daemon.principals;
      };
      expected = {
        listen = "100.77.108.100:8415";
        defaultTarget = "geoffcloud-home";
        targets.geoffcloud-home = "http://127.0.0.1:7070";
        sharesTheRelease = true;
        principals = {
          "0hpE6styFKfCcbWrvigzCp9HbZU5nVgY" = [ "geoffcloud-home" ];
          "service:boxxy" = [ "geoffcloud-home" ];
          "service:nixie" = [ "geoffcloud-home" ];
          "service:wringer-ro" = [ "geoffcloud-home" ];
        };
      };
    };
    testSignsBoxxysAgentsInWithTheirGithubRoles = {
      expr = {
        profiles = lib.mapAttrs (_: agent: agent.auth.profiles) (
          lib.filterAttrs (name: _: lib.hasPrefix "boxxy-" name) config.services.atc-daemon.agents
        );
        secrets = lib.mapAttrs (_: profile: profile.secret) config.services.atc-daemon.authProfiles;
      };
      expected = {
        profiles = {
          boxxy-build = [
            "claude"
            "github-build"
            "linear"
            "op-connect"
            "pepys-telemetry"
            "stickybeak"
            "codex"
            "files-upload"
          ];
          boxxy-build-bug = [
            "claude"
            "github-build"
            "linear"
            "pepys-telemetry"
            "stickybeak"
            "codex"
            "files-upload"
            "grafana"
          ];
          boxxy-read = [
            "claude"
            "github-read"
            "linear"
            "op-connect"
            "pepys-telemetry"
            "stickybeak"
            "files-upload"
          ];
        };
        # each secret that the daemon's impd token must be able to grant (docs/runbooks/home-server.md)
        secrets = {
          claude = "claude-setup-token";
          codex = "codex-chatgpt";
          files-upload = "files-upload";
          github = "github-imp-agents";
          github-build = "gh-build";
          github-read = "gh-read";
          grafana = "grafana-mcp-agents";
          linear = "linear-imp-agents";
          op-connect = "op-connect";
          pepys-telemetry = "pepys-telemetry";
          stickybeak = "stickybeak";
        };
      };
    };
    testRelaysConnectTelemetryStickybeakAndGrafanaToGeoffcloudsRelays = {
      expr = {
        inherit (config.services.bridge-relays)
          onepassword-connect-relay
          pepys-ingest-relay
          stickybeak-relay
          grafana-mcp-agents-relay
          ;
        inherit (geoffcloud.config.services.bridge-relays)
          onepassword-connect-home-relay
          pepys-ingest-home-relay
          stickybeak-home-relay
          grafana-mcp-agents-home-relay
          home-journal-relay
          ;
      };
      expected = {
        onepassword-connect-relay = {
          label = "the relay onepassword-connect-relay";
          interface = "podman0";
          address = "10.88.0.1";
          port = 18081;
          allowedSubnet = "10.88.0.0/16";
          target = "100.69.47.33:18086";
        };
        onepassword-connect-home-relay = {
          label = "the relay onepassword-connect-home-relay";
          interface = "tailscale0";
          address = "100.69.47.33";
          port = 18086;
          allowedSubnet = "100.77.108.100/32";
          target = "10.43.82.198:8000";
        };
        pepys-ingest-relay = {
          label = "the relay pepys-ingest-relay";
          interface = "podman0";
          address = "10.88.0.1";
          port = 18083;
          allowedSubnet = "10.88.0.0/16";
          target = "100.69.47.33:18085";
        };
        pepys-ingest-home-relay = {
          label = "the relay pepys-ingest-home-relay";
          interface = "tailscale0";
          address = "100.69.47.33";
          port = 18085;
          allowedSubnet = "100.77.108.100/32";
          target = "10.43.82.200:8080";
        };
        stickybeak-relay = {
          label = "the relay stickybeak-relay";
          interface = "podman0";
          address = "10.88.0.1";
          port = 18087;
          allowedSubnet = "10.88.0.0/16";
          target = "100.69.47.33:18088";
        };
        stickybeak-home-relay = {
          label = "the relay stickybeak-home-relay";
          interface = "tailscale0";
          address = "100.69.47.33";
          port = 18088;
          allowedSubnet = "100.77.108.100/32";
          target = "10.43.0.81:8417";
        };
        grafana-mcp-agents-relay = {
          label = "the relay grafana-mcp-agents-relay";
          interface = "podman0";
          address = "10.88.0.1";
          port = 18090;
          allowedSubnet = "10.88.0.0/16";
          target = "100.69.47.33:18091";
        };
        home-journal-relay = {
          label = "the relay home-journal-relay";
          interface = "tailscale0";
          address = "100.69.47.33";
          port = 18092;
          allowedSubnet = "100.77.108.100/32";
          target = "10.43.0.84:18092";
        };
        grafana-mcp-agents-home-relay = {
          label = "the relay grafana-mcp-agents-home-relay";
          interface = "tailscale0";
          address = "100.69.47.33";
          port = 18091;
          allowedSubnet = "100.77.108.100/32";
          target = "10.43.0.83:8000";
        };
      };
    };
    testStartsCodexWithTheSubscriptionAndSharedSkills = {
      expr = config.services.atc-daemon.agents.codex;
      expected = {
        auth.profiles = [
          "codex"
          "github"
          "pepys-telemetry"
          "stickybeak"
        ];
        skills = [ "/var/lib/boxxy-skills/current/skills/*" ];
      };
    };
    testSignsClaudeSessionsAndTheirCodexIn = {
      expr = {
        inherit (config.services.atc-daemon.agents.claude.auth) profiles;
        inherit (config.services.atc-daemon.authProfiles) codex;
      };
      expected = {
        profiles = [
          "claude"
          "github"
          "linear"
          "op-connect"
          "pepys-telemetry"
          "stickybeak"
          "codex"
          "files-upload"
        ];
        codex = {
          secret = "codex-chatgpt";
          kind = "oauth";
          host = "chatgpt.com";
          header = "authorization";
          scheme = "bearer";
        };
      };
    };
    testLetsClaudeSessionsUploadWithoutTheToken = {
      expr = {
        inherit (config.services.atc-daemon.agents.claude) env;
        inherit (config.services.atc-daemon.authProfiles) files-upload;
      };
      expected = {
        env = {
          CLAUDE_CODE_DISABLE_ARTIFACT = "1";
          CLOUD_FILES_URL = "https://files.geoff.cloud/api/files";
        };
        files-upload = {
          secret = "files-upload";
          host = "files.geoff.cloud";
          header = "authorization";
          scheme = "bearer";
          env.CLOUD_FILES_TOKEN = "broker-placeholder";
        };
      };
    };
    testLetsOnlyBoxxysBugBuildsReadGrafana = {
      expr = {
        servers = lib.mapAttrs (_: agent: agent.auth.mcpServers or { }) config.services.atc-daemon.agents;
        inherit (config.services.atc-daemon.authProfiles) grafana;
        sameBesideAuth =
          removeAttrs config.services.atc-daemon.agents.boxxy-build-bug [ "auth" ]
          == removeAttrs config.services.atc-daemon.agents.boxxy-build [ "auth" ];
      };
      expected =
        let
          linear = {
            url = "https://mcp.linear.app/mcp";
            profile = "linear";
          };
        in
        {
          servers = {
            boxxy-build = { inherit linear; };
            boxxy-build-bug = {
              inherit linear;
              grafana = {
                url = "https://grafana.imp.internal/mcp";
                profile = "grafana";
              };
            };
            boxxy-read = { inherit linear; };
            claude = { inherit linear; };
            codex = { };
          };
          grafana = {
            secret = "grafana-mcp-agents";
            host = "grafana.imp.internal";
            header = "authorization";
            scheme = "bearer";
          };
          sameBesideAuth = true;
        };
    };
    testMirrorsTheOwnersReposFromAStagedKey = {
      expr = {
        inherit (config.services.github-mirror)
          enable
          owner
          appFile
          apiURL
          gitURL
          ;
        onGeoffcloud = geoffcloud.config.systemd.services ? github-mirror;
      };
      expected = {
        enable = true;
        owner = "zgeoff";
        appFile = "/var/lib/github-mirror-secrets/github-app.json";
        apiURL = "https://api.github.com";
        gitURL = "https://github.com";
        onGeoffcloud = false;
      };
    };
    testReceivesThePCsBackupsThroughAForcedCommand = {
      expr = {
        inherit (config.services.pc-backup) enable quota;
        keys = map withoutStoreHashes config.users.users.pc-backup.openssh.authorizedKeys.keys;
        keyFiles = config.users.users.pc-backup.openssh.authorizedKeys.keyFiles;
        sshdMatch = lib.hasInfix ''
          Match User pc-backup
            DisableForwarding yes
            PermitTTY no
            ClientAliveInterval 30
            ClientAliveCountMax 4
          Match all
        '' config.services.openssh.extraConfig;
        onGeoffcloud = geoffcloud.config.users.users ? pc-backup;
      };
      expected = {
        enable = true;
        quota = "1T";
        keys = [
          ''restrict,command="<store>/pc-backup-serve/bin/pc-backup-serve" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHBa/wayQ2m7Z2T2XbLOjs1mB+LCvoSvqx4KlSmXJIfD pc-backup''
        ];
        keyFiles = [ ];
        sshdMatch = true;
        onGeoffcloud = false;
      };
    };
    testRunsNoClusterAndNoPublicTunnel = {
      expr = {
        k3s = config.services.k3s.enable;
        tunnels = builtins.filter (lib.hasPrefix "cloudflared") (
          builtins.attrNames config.systemd.services
        );
      };
      expected = {
        k3s = false;
        tunnels = [ ];
      };
    };
    testMountsTheSystemFromTheMirrorAndImportsBothDataPools = {
      expr = {
        inherit (config.boot.zfs) extraPools;
        impPool = imp.zfs.pool;
        systemMirror = config.disko.devices.zpool.rpool.mode;
        fileSystems = lib.mapAttrs (_: fileSystem: fileSystem.device) config.fileSystems;
      };
      expected = {
        extraPools = [
          "fast"
          "bulk"
        ];
        impPool = "fast";
        systemMirror = "mirror";
        fileSystems = {
          "/" = "rpool/root";
          "/nix" = "rpool/nix";
          "/var/lib/github-mirror" = "bulk/github-mirror";
          "/var/lib/pc-backup" = "bulk/pc-backup";
          "/boot" = "/dev/disk/by-partlabel/disk-a-ESP";
          "/boot-fallback" = "/dev/disk/by-partlabel/disk-b-ESP";
        };
      };
    };
  };
in
assert lib.assertMsg (failures == [ ]) "geoffcloud-home-eval: ${builtins.toJSON failures}";
pkgs.writeText "geoffcloud-home-eval" (
  builtins.unsafeDiscardStringContext config.system.build.toplevel.drvPath
)
