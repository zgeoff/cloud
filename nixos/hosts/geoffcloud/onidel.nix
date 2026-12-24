# The hardware of geoffcloud-onidel, the Onidel VM in Melbourne: 8 vCPU (EPYC 7513, nested KVM), 31 GiB RAM.
# vda: root (disko.nix). vdb: imp's ZFS pool.
{ lib, modulesPath, ... }:
let
  topology = import ../../topology.nix;
in
{
  imports = [ (modulesPath + "/profiles/qemu-guest.nix") ];

  boot = {
    loader.systemd-boot.enable = true;
    loader.efi.canTouchEfiVariables = true;
    kernelModules = [ "kvm-amd" ];
    # root is ext4; never force-import a pool another host may own
    zfs.forceImportRoot = false;
    # virtio disks have no serial, so /dev/disk/by-id (the default) has no vdb link
    zfs.devNodes = "/dev/disk/by-partuuid";
  };

  # Onidel gives a static address; no DHCP on this network
  networking = {
    useDHCP = false;
    interfaces.eth0 = {
      ipv4.addresses = [
        {
          address = topology.vm.publicIPv4;
          prefixLength = topology.vm.publicIPv4PrefixLength;
        }
      ];
      ipv6.addresses = [
        {
          address = topology.vm.publicIPv6;
          prefixLength = topology.vm.publicIPv6PrefixLength;
        }
      ];
    };
    defaultGateway = {
      address = "104.250.100.1";
      interface = "eth0";
    };
    defaultGateway6 = {
      address = "fe80::1";
      interface = "eth0";
    };
    nameservers = [
      "1.1.1.1"
      "2606:4700:4700::1111"
    ];
  };
  # the NIC is eth0 on Onidel; keep the kernel name rather than a predictable one
  networking.usePredictableInterfaceNames = false;

  # the root disk's part of the read-ahead: the kernel derives 8 MiB for vda, at which Alloy's
  # journal reads and Prometheus's TSDB reads thrash their memory cgroups
  services.disk-read-ahead.devices = lib.mkBefore [ "vda" ];
}
