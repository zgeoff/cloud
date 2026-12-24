# The OVH dedicated server's hardware: Ryzen 5 5600X (6 cores, 12 threads), 32 GB of ECC memory,
# two 512 GB NVMe drives (disko.nix), an Intel X550 NIC, UEFI with Secure Boot off, no usable TPM.
# geoffcloud and geoffcloud-ovh-staging both import it. docs/runbooks/ovh-server.md installs it.
{ config, pkgs, ... }:
let
  topology = import ../../topology.nix;
  # the NIC's port with a cable, matched by its MAC: kernel and predictable names both follow the
  # hardware's enumeration
  wan = {
    name = "wan0";
    mac = "d0:50:99:dd:5d:d5";
  };
  disks = config.disko.devices.disk;
in
{
  hardware.cpu.amd.updateMicrocode = true;

  boot = {
    initrd.availableKernelModules = [
      "nvme"
      "xhci_pci"
      "ahci"
      "usbhid"
    ];
    kernelModules = [ "kvm-amd" ];
    supportedFilesystems = [ "zfs" ];

    # The firmware always starts from the network first, and OVH's loader then starts the disk, so
    # NixOS never changes the firmware's boot entries. Each drive's EFI partition holds GRUB at the
    # removable-media path, with its own kernels, so the server starts with either drive missing.
    loader.efi.canTouchEfiVariables = false;
    loader.grub = {
      enable = true;
      efiSupport = true;
      efiInstallAsRemovable = true;
      # GRUB reads the kernels from the EFI partition it starts from, so it needs no ZFS support.
      # The limit keeps old generations from filling that 1 GiB partition
      copyKernels = true;
      configurationLimit = 8;
      mirroredBoots = [
        {
          path = "/boot";
          devices = [ "nodev" ];
        }
        {
          path = "/boot-fallback";
          devices = [ "nodev" ];
        }
      ];
    };

    # rpool is this server's alone, and it is last imported under another host ID after the
    # installer, and again after the staging system switches to geoffcloud. Without the force,
    # the boot then stops with no root. It does not force tank (forceImportAll stays off).
    zfs.forceImportRoot = true;
  };

  networking = {
    useDHCP = false;
    interfaces.${wan.name} = {
      ipv4.addresses = [
        {
          address = topology.host.publicIPv4;
          prefixLength = topology.host.publicIPv4PrefixLength;
        }
      ];
      ipv6.addresses = [
        {
          address = topology.host.publicIPv6;
          prefixLength = topology.host.publicIPv6PrefixLength;
        }
      ];
    };
    defaultGateway = {
      address = "51.161.199.254";
      interface = wan.name;
    };
    # outside the /64: naming the interface adds the on-link route to it
    defaultGateway6 = {
      address = "2402:1f00:8201:2ff:ff:ff:ff:ff";
      interface = wan.name;
    };
    # OVH's resolver, and a public one
    nameservers = [
      "213.186.33.99"
      "1.1.1.1"
    ];
  };
  systemd.network.links."10-${wan.name}" = {
    matchConfig.PermanentMACAddress = wan.mac;
    linkConfig.Name = wan.name;
  };

  # one drive has used 48% of its rated life
  services.smartd.enable = true;
  services.zfs.autoScrub.enable = true;

  # makes partition 3 on both drives and the pool tank on them, once
  environment.systemPackages = [
    (pkgs.callPackage ./create-tank.nix {
      zfs = config.boot.zfs.package;
      disks = [
        disks.a.device
        disks.b.device
      ];
    })
  ];
}
