# The layout of both NVMe drives of the OVH server: an EFI partition and the system's half of
# rpool. It declares nothing past the second partition. The rest of each drive holds the data pool,
# which a separate script makes once, so a reinstall that formats and mounts this file leaves that
# pool alone. Never run
# disko's destroy mode against it: that mode wipes whole drives.
# Drives by /dev/disk/by-id, read from the server.
let
  # one drive's partitions; `esp` is where its EFI partition mounts
  buildDisk =
    { serial, esp }:
    {
      type = "disk";
      device = "/dev/disk/by-id/nvme-WDC_CL_SN720_SDAQNTW-512G-2000_${serial}";
      content = {
        type = "gpt";
        partitions = {
          ESP = {
            priority = 1;
            size = "1G";
            type = "EF00";
            content = {
              type = "filesystem";
              format = "vfat";
              mountpoint = esp;
              # nofail: the server boots with either drive missing
              mountOptions = [
                "umask=0077"
                "nofail"
                "x-systemd.device-timeout=10s"
              ];
            };
          };
          system = {
            priority = 2;
            size = "100G";
            type = "BF00";
            content = {
              type = "zfs";
              pool = "rpool";
            };
          };
        };
      };
    };
in
{
  disko.devices = {
    disk = {
      a = buildDisk {
        serial = "1851BC803563";
        esp = "/boot";
      };
      b = buildDisk {
        serial = "192733445810";
        esp = "/boot-fallback";
      };
    };
    zpool.rpool = {
      type = "zpool";
      mode = "mirror";
      options.ashift = "12";
      rootFsOptions = {
        mountpoint = "none";
        compression = "lz4";
        atime = "off";
        xattr = "sa";
        # journald sets ACLs on its logs
        acltype = "posixacl";
      };
      datasets = {
        root = {
          type = "zfs_fs";
          mountpoint = "/";
          options.mountpoint = "legacy";
        };
        nix = {
          type = "zfs_fs";
          mountpoint = "/nix";
          options.mountpoint = "legacy";
        };
      };
    };
  };
}
