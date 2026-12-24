# The ZFS cache limit on the kernel command line. imp's module sets it in modprobe.d, which the
# initrd does not read, and on this server the initrd loads zfs for rpool. The limit is the
# module's, so it covers rpool and tank together.
{ config, ... }:
{
  boot.kernelParams = [
    "zfs.zfs_arc_max=${toString (config.services.imp.zfs.arcMaxMiB * 1024 * 1024)}"
  ];
}
