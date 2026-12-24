# Evaluates geoffcloud-ovh-staging and checks that it runs no workload: no unit, timer or mount of
# one, and nothing that imports tank. Two hosts with the live identity would share its tunnels and
# act twice. It also checks the public SSH rule. It builds nothing of the host.
# Run: bun run test:nixos geoffcloud-ovh-staging-eval
{
  pkgs,
  staging,
  # the system with every workload, whose units show that each pattern below names a real one
  geoffcloudOVH,
}:
let
  inherit (pkgs) lib;
  config = staging.config;

  # each matches units of the workloads on geoffcloud-ovh
  workloadPatterns = [
    "k3s.*"
    "imp-.*"
    "impd-.*"
    "podman.*"
    "atc-.*"
    "preview.*"
    "model-gateway.*"
    "git-mirror.*"
    "cloudflared.*"
    "drift-check.*"
    ".*-relay(-listen)?"
    "boxxy-.*"
    "agent-image.*"
    "host-.*"
    "switch-.*"
    "disk-read-ahead"
    "tank-.*"
    "zfs-(import|sync)-tank"
  ];
  # Alloy and the backups have no unit of their own on the host: they run in k3s and in imp-host
  absentPatterns = [
    ".*alloy.*"
    ".*backup.*"
  ];

  # every name that NixOS gives a unit under /etc/systemd, however a module declares it, without its
  # .service or .timer: the unit's own, its aliases, which NixOS links to it, and the units it is
  # linked under as wanted, required or upheld. testInstallsUnitsFromKnownPackagesAlone covers the
  # units that a package brings.
  collectUnits =
    system:
    let
      collectNames =
        name: unit: [ name ] ++ unit.aliases ++ unit.wantedBy ++ unit.requiredBy ++ unit.upheldBy;
    in
    map (name: builtins.head (builtins.match "(.*)\\.[a-z]+" name)) (
      lib.concatLists (
        lib.mapAttrsToList collectNames system.config.systemd.units
        ++ lib.mapAttrsToList collectNames system.config.systemd.user.units
      )
    );
  matchesAny = patterns: name: lib.any (pattern: builtins.match pattern name != null) patterns;
  collectWorkloadUnits =
    system:
    lib.unique (
      builtins.filter (matchesAny (workloadPatterns ++ absentPatterns)) (collectUnits system)
    );

  withK3s = staging.extendModules { modules = [ { services.k3s.enable = true; } ]; };
  withRawK3s = staging.extendModules {
    modules = [ { systemd.units."k3s.service".text = "[Service]\nExecStart=/bin/true\n"; } ];
  };
  withAliasedK3s = staging.extendModules {
    modules = [
      {
        systemd.services.cluster = {
          aliases = [ "k3s.service" ];
          script = "true";
        };
      }
    ];
  };
  withInstaller = staging.extendModules {
    modules = [
      {
        geoffcloud.ovhStaging.installerSSHSources = [
          "203.0.113.7"
          "2001:db8::/64"
        ];
      }
    ];
  };

  failures = lib.runTests {
    testRunsNoWorkloadUnit = {
      expr = collectWorkloadUnits staging;
      expected = [ ];
    };
    testFindsK3sWhenItIsAdded = {
      expr = collectWorkloadUnits withK3s;
      expected = [ "k3s" ];
    };
    testFindsAWorkloadUnitDeclaredByItsText = {
      expr = collectWorkloadUnits withRawK3s;
      expected = [ "k3s" ];
    };
    testFindsAWorkloadUnitUnderAnAlias = {
      expr = collectWorkloadUnits withAliasedK3s;
      expected = [ "k3s" ];
    };
    # systemd.packages links a package's unit files with no entry in systemd.units
    testInstallsUnitsFromKnownPackagesAlone = {
      expr = lib.unique (lib.naturalSort (map lib.getName config.systemd.packages));
      expected = [
        "dbus"
        "dbus-broker"
        "lvm2"
        "nix"
        "tailscale"
        "util-linux"
        "zfs"
      ];
    };
    testEveryWorkloadPatternNamesAUnitOfTheFullSystem = {
      expr = builtins.filter (
        pattern: !(lib.any (matchesAny [ pattern ]) (collectUnits geoffcloudOVH))
      ) workloadPatterns;
      expected = [ ];
    };
    testImportsAndMountsNothingButTheSystem = {
      expr = {
        extraPools = config.boot.zfs.extraPools;
        fileSystems = lib.mapAttrs (_: fileSystem: fileSystem.device) config.fileSystems;
      };
      expected = {
        extraPools = [ ];
        fileSystems = {
          "/" = "rpool/root";
          "/nix" = "rpool/nix";
          "/boot" = "/dev/disk/by-partlabel/disk-a-ESP";
          "/boot-fallback" = "/dev/disk/by-partlabel/disk-b-ESP";
        };
      };
    };
    testHasItsOwnNameAndHostID = {
      expr = { inherit (config.networking) hostName hostId; };
      expected = {
        hostName = "geoffcloud-ovh";
        hostId = "8e3a1f6c";
      };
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
          "owner.pub"
          "zgeoff-agent.pub"
        ];
      };
    };
    testOpensPublicSSHToTheOnidelHostAlone = {
      expr = {
        inherit (config.networking.firewall)
          enable
          allowedTCPPorts
          allowedUDPPorts
          extraInputRules
          ;
        inherit (config.services.openssh) openFirewall;
        flushRuleset = config.networking.nftables.flushRuleset;
      };
      expected = {
        enable = true;
        allowedTCPPorts = [ ];
        allowedUDPPorts = [ 41641 ];
        extraInputRules = "ip saddr { 104.250.100.18 } tcp dport 22 accept\n";
        openFirewall = false;
        flushRuleset = false;
      };
    };
    testOpensPublicSSHToTheInstallersAddressesToo = {
      expr = withInstaller.config.networking.firewall.extraInputRules;
      expected = ''
        ip saddr { 104.250.100.18, 203.0.113.7 } tcp dport 22 accept
        ip6 saddr { 2001:db8::/64 } tcp dport 22 accept
      '';
    };
    testRunsTailscaleSSHAsTheLiveHostDoes = {
      expr = {
        inherit (config.services.tailscale) enable authKeyFile extraUpFlags;
      };
      expected = {
        enable = true;
        authKeyFile = "/var/lib/tailscale/authkey";
        extraUpFlags = [
          "--advertise-tags=tag:cloud"
          "--ssh"
        ];
      };
    };
  };
in
assert lib.assertMsg (failures == [ ]) "geoffcloud-ovh-staging-eval: ${builtins.toJSON failures}";
pkgs.writeText "geoffcloud-ovh-staging-eval" (
  builtins.unsafeDiscardStringContext config.system.build.toplevel.drvPath
)
