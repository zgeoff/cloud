# The layout of the home server's two NVMe drives: an EFI partition and the system's half of rpool on
# each. It declares nothing past the second partition. The rest of each drive holds the pool fast,
# and the hard drive holds the pool bulk. create-pools makes both once, so a reinstall that formats
# and mounts this file leaves them alone. Never run disko's destroy mode against it: that mode wipes
# whole drives. Drives by /dev/disk/by-id, read from the server.
let
  # one drive's partitions; `esp` is where its EFI partition mounts
  buildDisk =
    { id, esp }:
    {
      type = "disk";
      device = "/dev/disk/by-id/${id}";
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
        id = "nvme-Samsung_SSD_980_PRO_1TB_S5GXNF0R407326D";
        esp = "/boot";
      };
      b = buildDisk {
        id = "nvme-KINGSTON_SNV3S1000G_50026B7384732D6D";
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
