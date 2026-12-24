# The home server's hardware: Ryzen 5 5600X (6 cores, 12 threads), 64 GB of memory, two 1 TB NVMe
# drives (disko.nix), an 8 TB hard drive, an Intel I225-V NIC, UEFI with Secure Boot off.
{ config, pkgs, ... }:
let
  disks = config.disko.devices.disk;
in
{
  hardware.cpu.amd.updateMicrocode = true;
  hardware.enableRedistributableFirmware = true;

  boot = {
    initrd.availableKernelModules = [
      "nvme"
      "xhci_pci"
      "ahci"
      "usbhid"
      "usb_storage"
      "sd_mod"
    ];
    kernelModules = [ "kvm-amd" ];
    supportedFilesystems = [ "zfs" ];

    # Each drive's EFI partition holds GRUB at the removable-media path, with its own kernels, so the
    # server starts with either drive missing.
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

    # rpool is this server's alone, and the installer last imported it under another host ID. Without
    # the force, the first boot stops with no root. It does not force the data pools
    # (forceImportAll stays off).
    zfs.forceImportRoot = true;
  };

  # the one wired port, by its driver, since its kernel name follows the PCIe devices around it
  systemd.network.links."10-lan0" = {
    matchConfig.Driver = "igc";
    linkConfig.Name = "lan0";
  };
  networking = {
    useDHCP = false;
    interfaces.lan0.useDHCP = true;
  };

  services.smartd.enable = true;
  services.zfs.autoScrub.enable = true;

  # makes the pools fast and bulk, once
  environment.systemPackages = [
    (pkgs.callPackage ./create-pools.nix {
      zfs = config.boot.zfs.package;
      fastDisks = [
        disks.a.device
        disks.b.device
      ];
      bulkDisk = "/dev/disk/by-id/ata-ST8000VN002-2ZM188_WPV3F934";
    })
  ];
}
