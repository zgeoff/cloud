# Evaluates networking.cloudHost apart from any host's config and checks the inet cloud_host table
# it renders and the module's assertions, then pins geoffcloud's own table whole and checks its
# syntax with nft. Each module case evaluates its own config through
# test-utils/build-module-system.nix. Each case runs on its own, in a fresh directory, as a bun test, which reports each case and fails the check when any case
# fails.
# Run: bun run test:nixos cloud-host-firewall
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

  cases = [
    {
      title = "it renders each admission as an accept from its path, then a drop of its port, sorted by port";
      script =
        let
          table =
            (buildModuleSystem ../modules/cloud-host-firewall.nix {
              networking.nftables = {
                enable = true;
                flushRuleset = false;
              };
              networking.cloudHost.admissions = [
                {
                  port = 18081;
                  interface = "podman0";
                  sourceCIDR = "10.88.0.0/16";
                  destinationAddress = "10.88.0.1";
                }
                {
                  port = 8415;
                  interface = "cni0";
                  sourceCIDR = "10.42.0.0/16";
                  destinationAddress = "100.64.0.1";
                }
              ];
            }).config.networking.nftables.tables.cloud_host;
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          assert_equal ${lib.escapeShellArg table.family} inet
          diff -u - actual <<'EOF'
          chain input {
            type filter hook input priority filter - 10; policy accept;
            tcp dport 8415 iifname "cni0" ip saddr 10.42.0.0/16 ip daddr 100.64.0.1 accept
            tcp dport 8415 drop
            tcp dport 18081 iifname "podman0" ip saddr 10.88.0.0/16 ip daddr 10.88.0.1 accept
            tcp dport 18081 drop
          }
          EOF
        '';
    }
    {
      title = "it adds no table without an admission";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = true;
              flushRuleset = false;
            };
          };
          hasTable = system.config.networking.nftables.tables ? cloud_host;
        in
        ''
          # a cloud_host table
          assert_equal ${lib.boolToString hasTable} false
          # failed assertions
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it fails no assertion for a valid config";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = true;
              flushRuleset = false;
            };
            networking.cloudHost.admissions = [
              {
                port = 8415;
                interface = "cni0";
                sourceCIDR = "10.42.0.0/16";
                destinationAddress = "100.64.0.1";
              }
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it renders every accept of a port, sorted by interface, before the one drop of that port";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = true;
              flushRuleset = false;
            };
            networking.cloudHost.admissions = [
              {
                port = 8415;
                interface = "tailscale0";
                sourceCIDR = "100.64.0.2/32";
                destinationAddress = "100.64.0.1";
              }
              {
                port = 8415;
                interface = "cni0";
                sourceCIDR = "10.42.0.0/16";
                destinationAddress = "100.64.0.1";
              }
            ];
          };
          table = system.config.networking.nftables.tables.cloud_host;
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          diff -u - actual <<'EOF'
          chain input {
            type filter hook input priority filter - 10; policy accept;
            tcp dport 8415 iifname "cni0" ip saddr 10.42.0.0/16 ip daddr 100.64.0.1 accept
            tcp dport 8415 iifname "tailscale0" ip saddr 100.64.0.2/32 ip daddr 100.64.0.1 accept
            tcp dport 8415 drop
          }
          EOF
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it renders each input drop, sorted by port and interface, in an input chain with no forward chain";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = true;
              flushRuleset = false;
            };
            networking.cloudHost.inputDrops = [
              {
                port = 2222;
                interface = "cni0";
              }
              {
                port = 22;
                interface = "flannel.1";
              }
              {
                port = 22;
                interface = "cni0";
              }
            ];
          };
          table = system.config.networking.nftables.tables.cloud_host;
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          # the table's family
          assert_equal ${lib.escapeShellArg table.family} inet
          diff -u - actual <<'EOF'
          chain input {
            type filter hook input priority filter - 10; policy accept;
            tcp dport 22 iifname "cni0" drop
            tcp dport 22 iifname "flannel.1" drop
            tcp dport 2222 iifname "cni0" drop
          }
          EOF
          # failed assertions
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it renders the input drops before the admissions, whatever their ports";
      script =
        let
          table =
            (buildModuleSystem ../modules/cloud-host-firewall.nix {
              networking.nftables = {
                enable = true;
                flushRuleset = false;
              };
              networking.cloudHost.admissions = [
                {
                  port = 8415;
                  interface = "cni0";
                  sourceCIDR = "10.42.0.0/16";
                  destinationAddress = "100.64.0.1";
                }
              ];
              networking.cloudHost.inputDrops = [
                {
                  port = 9022;
                  interface = "cni0";
                }
              ];
            }).config.networking.nftables.tables.cloud_host;
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          diff -u - actual <<'EOF'
          chain input {
            type filter hook input priority filter - 10; policy accept;
            tcp dport 9022 iifname "cni0" drop
            tcp dport 8415 iifname "cni0" ip saddr 10.42.0.0/16 ip daddr 100.64.0.1 accept
            tcp dport 8415 drop
          }
          EOF
        '';
    }
    {
      title = "it fails both assertions for input drops alone without nftables and with a flushed ruleset";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = false;
              flushRuleset = true;
            };
            networking.cloudHost.inputDrops = [
              {
                port = 22;
                interface = "cni0";
              }
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "networking.cloudHost needs networking.nftables.enable: inet cloud_host is an nftables table"
                "networking.cloudHost needs networking.nftables.flushRuleset off: a flush drops the tables of imp, k3s and netavark"
              ]
            )
          }
        '';
    }
    {
      title = "it renders each forward drop, sorted by interface, in a forward chain with no input chain";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = true;
              flushRuleset = false;
            };
            networking.cloudHost.forwardDrops = [
              {
                interface = "flannel.1";
                destinationCIDR = "10.88.0.0/16";
              }
              {
                interface = "cni0";
                destinationCIDR = "10.88.0.0/16";
              }
            ];
          };
          table = system.config.networking.nftables.tables.cloud_host;
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          # the table's family
          assert_equal ${lib.escapeShellArg table.family} inet
          diff -u - actual <<'EOF'
          chain forward {
            type filter hook forward priority filter - 10; policy accept;
            iifname "cni0" ip daddr 10.88.0.0/16 drop
            iifname "flannel.1" ip daddr 10.88.0.0/16 drop
          }
          EOF
          # failed assertions
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} '[]'
        '';
    }
    {
      title = "it renders the input chain, then the forward chain, when it has admissions and forward drops";
      script =
        let
          table =
            (buildModuleSystem ../modules/cloud-host-firewall.nix {
              networking.nftables = {
                enable = true;
                flushRuleset = false;
              };
              networking.cloudHost.admissions = [
                {
                  port = 8415;
                  interface = "cni0";
                  sourceCIDR = "10.42.0.0/16";
                  destinationAddress = "100.64.0.1";
                }
              ];
              networking.cloudHost.forwardDrops = [
                {
                  interface = "cni0";
                  destinationCIDR = "192.168.7.0/24";
                }
              ];
            }).config.networking.nftables.tables.cloud_host;
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          diff -u - actual <<'EOF'
          chain input {
            type filter hook input priority filter - 10; policy accept;
            tcp dport 8415 iifname "cni0" ip saddr 10.42.0.0/16 ip daddr 100.64.0.1 accept
            tcp dport 8415 drop
          }
          chain forward {
            type filter hook forward priority filter - 10; policy accept;
            iifname "cni0" ip daddr 192.168.7.0/24 drop
          }
          EOF
        '';
    }
    {
      title = "it fails both assertions for forward drops alone without nftables and with a flushed ruleset";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = false;
              flushRuleset = true;
            };
            networking.cloudHost.forwardDrops = [
              {
                interface = "cni0";
                destinationCIDR = "10.88.0.0/16";
              }
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "networking.cloudHost needs networking.nftables.enable: inet cloud_host is an nftables table"
                "networking.cloudHost needs networking.nftables.flushRuleset off: a flush drops the tables of imp, k3s and netavark"
              ]
            )
          }
        '';
    }
    {
      title = "it closes SSH on geoffcloud to the pod interfaces and drops their forwarded traffic to the Podman subnet, in a table nft accepts";
      script =
        let
          table = geoffcloud.config.networking.nftables.tables.cloud_host;
          ruleset = pkgs.writeText "cloud-host.nft" ''
            table ${table.family} cloud_host {
            ${table.content}}
          '';
        in
        ''
          printf '%s' ${lib.escapeShellArg table.content} > actual

          assert_equal ${lib.escapeShellArg table.family} inet
          diff -u - actual <<'EOF'
          chain input {
            type filter hook input priority filter - 10; policy accept;
            tcp dport 22 iifname "cni0" drop
            tcp dport 22 iifname "flannel.1" drop
            tcp dport 8415 iifname "cni0" ip saddr 10.42.0.0/16 ip daddr 100.69.47.33 accept
            tcp dport 8415 iifname "tailscale0" ip saddr 100.67.122.120/32 ip daddr 100.69.47.33 accept
            tcp dport 8415 drop
            tcp dport 8789 iifname "podman0" ip saddr 10.88.0.0/16 ip daddr 10.88.0.1 accept
            tcp dport 8789 drop
            tcp dport 8791 iifname "cni0" ip saddr 10.42.0.0/16 ip daddr 100.69.47.33 accept
            tcp dport 8791 drop
            tcp dport 18081 iifname "podman0" ip saddr 10.88.0.0/16 ip daddr 10.88.0.1 accept
            tcp dport 18081 drop
            tcp dport 18083 iifname "podman0" ip saddr 10.88.0.0/16 ip daddr 10.88.0.1 accept
            tcp dport 18083 drop
            tcp dport 18084 iifname "podman0" ip saddr 10.88.0.0/16 ip daddr 10.88.0.1 accept
            tcp dport 18084 drop
            tcp dport 18085 iifname "tailscale0" ip saddr 100.77.108.100/32 ip daddr 100.69.47.33 accept
            tcp dport 18085 drop
            tcp dport 18086 iifname "tailscale0" ip saddr 100.77.108.100/32 ip daddr 100.69.47.33 accept
            tcp dport 18086 drop
            tcp dport 18087 iifname "podman0" ip saddr 10.88.0.0/16 ip daddr 10.88.0.1 accept
            tcp dport 18087 drop
            tcp dport 18088 iifname "tailscale0" ip saddr 100.77.108.100/32 ip daddr 100.69.47.33 accept
            tcp dport 18088 drop
            tcp dport 18089 iifname "tailscale0" ip saddr 100.67.122.120/32 ip daddr 100.69.47.33 accept
            tcp dport 18089 drop
            tcp dport 18091 iifname "tailscale0" ip saddr 100.77.108.100/32 ip daddr 100.69.47.33 accept
            tcp dport 18091 drop
          }
          chain forward {
            type filter hook forward priority filter - 10; policy accept;
            iifname "cni0" ip daddr 10.88.0.0/16 drop
            iifname "flannel.1" ip daddr 10.88.0.0/16 drop
          }
          EOF
          # the build sandbox grants no netlink, so nft checks against the Linux kernel library
          # through its hijack, as NixOS's own networking.nftables.checkRuleset does
          NIX_REDIRECTS=/etc/protocols=${pkgs.iana-etc}/etc/protocols:/etc/services=${pkgs.iana-etc}/etc/services \
            LD_PRELOAD="${pkgs.libredirect}/lib/libredirect.so ${pkgs.lklWithFirewall.lib}/lib/liblkl-hijack.so" \
            nft --check --file ${ruleset}
        '';
    }
    {
      title = "it fails an assertion when nftables flushes the ruleset";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = true;
              flushRuleset = true;
            };
            networking.cloudHost.admissions = [
              {
                port = 8415;
                interface = "cni0";
                sourceCIDR = "10.42.0.0/16";
                destinationAddress = "100.64.0.1";
              }
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "networking.cloudHost needs networking.nftables.flushRuleset off: a flush drops the tables of imp, k3s and netavark"
              ]
            )
          }
        '';
    }
    {
      title = "it fails an assertion without nftables";
      script =
        let
          system = buildModuleSystem ../modules/cloud-host-firewall.nix {
            networking.nftables = {
              enable = false;
              flushRuleset = false;
            };
            networking.cloudHost.admissions = [
              {
                port = 8415;
                interface = "cni0";
                sourceCIDR = "10.42.0.0/16";
                destinationAddress = "100.64.0.1";
              }
            ];
          };
        in
        ''
          assert_equal ${lib.escapeShellArg (builtins.toJSON (collectFailedAssertions system))} ${
            lib.escapeShellArg (
              builtins.toJSON [
                "networking.cloudHost needs networking.nftables.enable: inet cloud_host is an nftables table"
              ]
            )
          }
        '';
    }
  ];
in
pkgs.runCommand "cloud-host-firewall-check"
  {
    nativeBuildInputs = [
      pkgs.diffutils
      pkgs.nftables
    ];
    # the shared test utilities pass their own tests before any case relies on them
    inherit testUtilsCheck;
  }
  ''
    ${buildRunCasesCommand "cloud-host-firewall" (renderCases cases)}
    touch $out
  ''
