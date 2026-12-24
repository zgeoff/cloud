# create-pools, the script of create-pools.sh, bound to the server's drives.
{
  lib,
  writeShellApplication,
  diffutils,
  gptfdisk,
  gnugrep,
  parted,
  util-linux,
  systemd,
  zfs,
  fastDisks,
  bulkDisk,
}:
writeShellApplication {
  name = "create-pools";
  runtimeInputs = [
    # cmp
    diffutils
    gptfdisk
    gnugrep
    # partprobe
    parted
    util-linux
    systemd
    zfs
  ];
  runtimeEnv = {
    FAST_DISKS = lib.concatStringsSep " " fastDisks;
    BULK_DISK = bulkDisk;
  };
  text = builtins.readFile ./create-pools.sh;
}
