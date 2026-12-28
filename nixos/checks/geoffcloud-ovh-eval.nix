# Evaluates geoffcloud, the OVH server's system with every workload, so a change that breaks the host
# config, or fails one of its module assertions, fails this check instead of the switch. It checks
# the system's name, host ID and memory limits, the relay to Grafana's MCP server, and the name of its
# k3s node and those its API's certificate holds. It checks what the hardware part sets, the addresses, the boot and the drives, on that system and on the staging system, so an
# override in either fails here. It builds nothing of either host.
# Run: bun run test:nixos geoffcloud-ovh-eval
{
  pkgs,
  geoffcloud,
  staging,
}:
let
  inherit (pkgs) lib;
  config = geoffcloud.config;
  topology = import ../topology.nix;
  layout = builtins.readFile ../hosts/geoffcloud-ovh/disko.nix;

  buildHardwareCases =
    system:
    let
      grub = system.config.boot.loader.grub;
    in
    {
      testGivesTheNICItsNameByItsMAC = {
        expr = {
          inherit (system.config.systemd.network.links."10-wan0") matchConfig linkConfig;
        };
        expected = {
          matchConfig.PermanentMACAddress = "d0:50:99:dd:5d:d5";
          linkConfig.Name = "wan0";
        };
      };
      testSetsTheStaticAddresses = {
        expr = {
          useDHCP = system.config.networking.useDHCP;
          ipv4 = map (
            a: "${a.address}/${toString a.prefixLength}"
          ) system.config.networking.interfaces.wan0.ipv4.addresses;
          ipv6 = map (
            a: "${a.address}/${toString a.prefixLength}"
          ) system.config.networking.interfaces.wan0.ipv6.addresses;
          gateway = { inherit (system.config.networking.defaultGateway) address interface; };
          gateway6 = { inherit (system.config.networking.defaultGateway6) address interface; };
          nameservers = system.config.networking.nameservers;
        };
        expected = {
          useDHCP = false;
          ipv4 = [ "51.161.199.147/24" ];
          ipv6 = [ "2402:1f00:8201:293::1/64" ];
          gateway = {
            address = "51.161.199.254";
            interface = "wan0";
          };
          gateway6 = {
            address = "2402:1f00:8201:2ff:ff:ff:ff:ff";
            interface = "wan0";
          };
          nameservers = [
            "213.186.33.99"
            "1.1.1.1"
          ];
        };
      };
      testBootsEitherDriveWithoutTouchingTheFirmware = {
        expr = {
          canTouchEfiVariables = system.config.boot.loader.efi.canTouchEfiVariables;
          systemdBoot = system.config.boot.loader.systemd-boot.enable;
          inherit (grub)
            enable
            efiSupport
            efiInstallAsRemovable
            copyKernels
            configurationLimit
            ;
          # a null mount point is the mirror's own path
          mirrors = map (mirror: {
            inherit (mirror) path devices efiSysMountPoint;
          }) grub.mirroredBoots;
          esps = map (path: system.config.fileSystems.${path}.device) [
            "/boot"
            "/boot-fallback"
          ];
          nofail = map (path: builtins.elem "nofail" system.config.fileSystems.${path}.options) [
            "/boot"
            "/boot-fallback"
          ];
          forceImportRoot = system.config.boot.zfs.forceImportRoot;
          forceImportAll = system.config.boot.zfs.forceImportAll;
          microcode = system.config.hardware.cpu.amd.updateMicrocode;
        };
        expected = {
          canTouchEfiVariables = false;
          systemdBoot = false;
          enable = true;
          efiSupport = true;
          efiInstallAsRemovable = true;
          copyKernels = true;
          configurationLimit = 8;
          mirrors = [
            {
              path = "/boot";
              devices = [ "nodev" ];
              efiSysMountPoint = null;
            }
            {
              path = "/boot-fallback";
              devices = [ "nodev" ];
              efiSysMountPoint = null;
            }
          ];
          esps = [
            "/dev/disk/by-partlabel/disk-a-ESP"
            "/dev/disk/by-partlabel/disk-b-ESP"
          ];
          nofail = [
            true
            true
          ];
          forceImportRoot = true;
          forceImportAll = false;
          microcode = true;
        };
      };
      testLaysOutTwoPartitionsOfEachDriveAndRpoolAlone = {
        expr = {
          disks = lib.mapAttrs (_: disk: {
            inherit (disk) device;
            partitions = lib.mapAttrs (_: partition: {
              inherit (partition) priority size type;
              # where the partition mounts, or the pool it joins
              content = lib.getAttrs (
                if partition.content.type == "zfs" then
                  [ "pool" ]
                else
                  [
                    "format"
                    "mountpoint"
                  ]
              ) partition.content;
            }) disk.content.partitions;
          }) system.config.disko.devices.disk;
          pools = builtins.attrNames system.config.disko.devices.zpool;
          mode = system.config.disko.devices.zpool.rpool.mode;
        };
        expected =
          let
            buildPartitions = mountpoint: {
              ESP = {
                priority = 1;
                size = "1G";
                type = "EF00";
                content = {
                  format = "vfat";
                  inherit mountpoint;
                };
              };
              system = {
                priority = 2;
                size = "100G";
                type = "BF00";
                content.pool = "rpool";
              };
            };
          in
          {
            disks = {
              a = {
                device = "/dev/disk/by-id/nvme-WDC_CL_SN720_SDAQNTW-512G-2000_1851BC803563";
                partitions = buildPartitions "/boot";
              };
              b = {
                device = "/dev/disk/by-id/nvme-WDC_CL_SN720_SDAQNTW-512G-2000_192733445810";
                partitions = buildPartitions "/boot-fallback";
              };
            };
            pools = [ "rpool" ];
            mode = "mirror";
          };
      };
      # a layout that named either would let a reinstall format the data
      testNeverNamesTheThirdPartitionOrTankInTheLayoutFile = {
        expr = builtins.filter (name: lib.hasInfix name layout) [
          "tank"
          "part3"
        ];
        expected = [ ];
      };
      testWatchesTheDrives = {
        expr = {
          smartd = system.config.services.smartd.enable;
          scrub = system.config.services.zfs.autoScrub.enable;
        };
        expected = {
          smartd = true;
          scrub = true;
        };
      };
    };
  # runTests runs the attributes named test..., so the suffix keeps the two systems' cases apart
  withSuffix = suffix: lib.mapAttrs' (name: case: lib.nameValuePair "${name}${suffix}" case);

  cases = {
    testNamesTheHostGeoffcloudOvh = {
      expr = config.networking.hostName;
      expected = "geoffcloud-ovh";
    };
    testKeepsTheHostIDThatThePoolMovesWith = {
      expr = config.networking.hostId;
      expected = "5ca71846";
    };
    # the volumes of the cluster are bound to the node of this name, so a new one strands them
    testPinsTheK3sNodeName = {
      expr = builtins.filter (lib.hasPrefix "--node-name") config.services.k3s.extraFlags;
      expected = [ "--node-name=geoffcloud" ];
    };
    testNamesTheHostAndItsTailnetAddressInTheK3sCertificate = {
      expr = builtins.filter (lib.hasPrefix "--tls-san") config.services.k3s.extraFlags;
      expected = [
        "--tls-san=geoffcloud"
        "--tls-san=geoffcloud-ovh"
        "--tls-san=${topology.tailnet.nodes.geoffcloud.address}"
      ];
    };
    testRelaysGrafanasMCPServerToHomePCAlone = {
      expr = config.services.bridge-relays.grafana-mcp-relay;
      expected = {
        label = "the relay grafana-mcp-relay";
        interface = "tailscale0";
        address = "100.69.47.33";
        port = 18089;
        allowedSubnet = "100.67.122.120/32";
        target = "10.43.0.82:8000";
      };
    };
    testKeepsTheMemoryLimits = {
      expr = {
        hugePages = config.boot.kernel.sysctl."vm.nr_hugepages";
        inherit (config.services.imp) ramBudgetMiB;
        inherit (config.services.imp.zfs) arcMaxMiB;
        arcKernelParams = builtins.filter (lib.hasPrefix "zfs.zfs_arc_max=") config.boot.kernelParams;
      };
      expected = {
        hugePages = 7168;
        ramBudgetMiB = 17408;
        arcMaxMiB = 3206;
        arcKernelParams = [ "zfs.zfs_arc_max=3361734656" ];
      };
    };
  };
  failures = lib.runTests (
    cases
    // withSuffix "OnTheFullSystem" (buildHardwareCases geoffcloud)
    // withSuffix "OnStaging" (buildHardwareCases staging)
  );
in
assert lib.assertMsg (failures == [ ]) "geoffcloud-ovh-eval: ${builtins.toJSON failures}";
pkgs.writeText "geoffcloud-ovh-eval" (
  builtins.unsafeDiscardStringContext config.system.build.toplevel.drvPath
)
