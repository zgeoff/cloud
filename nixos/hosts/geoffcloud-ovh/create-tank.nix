# create-tank, the script of create-tank.sh, bound to the server's two drives.
{
  lib,
  writeShellApplication,
  gptfdisk,
  util-linux,
  systemd,
  zfs,
  disks,
}:
writeShellApplication {
  name = "create-tank";
  runtimeInputs = [
    gptfdisk
    util-linux
    systemd
    zfs
  ];
  runtimeEnv.DISKS = lib.concatStringsSep " " disks;
  text = builtins.readFile ./create-tank.sh;
}
