# create-pools of geoffcloud-home on a booted VM, with real ZFS on two disks partitioned as the
# server's NVMe drives and a third, blank one as its hard drive. It checks each refusal, that a
# refusal leaves the disks alone, and the pools that a run makes.
# It needs KVM: run `bun run test:nixos geoffcloud-home-pools-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
in
pkgs.testers.runNixOSTest {
  name = "geoffcloud-home-pools-vm";
  nodes.machine =
    { config, ... }:
    {
      boot.supportedFilesystems = [ "zfs" ];
      networking.hostId = "0badc0de";
      environment.systemPackages = [
        pkgs.gptfdisk
        (pkgs.callPackage ../hosts/geoffcloud-home/create-pools.nix {
          zfs = config.boot.zfs.package;
          fastDisks = [
            "/dev/vdb"
            "/dev/vdc"
          ];
          bulkDisk = "/dev/vdd";
        })
      ];
      # sparse images: the script makes partitions of 820 GiB
      virtualisation.emptyDiskImages = [
        (1000 * 1024)
        (1000 * 1024)
        1024
      ];
    };

  testScript = ''
    def setup_test():
        for pool in ["fast", "bulk"]:
            machine.execute(f"zpool destroy {pool}")
        for disk in ["vdb", "vdc", "vdd"]:
            machine.succeed(f"wipefs --all --force /dev/{disk}?* /dev/{disk} || true")
            machine.succeed(f"sgdisk --zap-all /dev/{disk} || true", f"dd if=/dev/zero of=/dev/{disk} bs=1M count=2")
        for disk in ["vdb", "vdc"]:
            machine.succeed(f"sgdisk --new=1:0:+1G --new=2:0:+100G /dev/{disk}")
        machine.succeed("udevadm settle")


    def read_partitions():
        return machine.succeed("lsblk --noheadings --list --output NAME /dev/vdb /dev/vdc /dev/vdd").split()


    machine.wait_for_unit("multi-user.target", timeout=300)


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it makes fast as a mirror of both drives and bulk on the hard drive"):
        setup_test()

        machine.succeed("create-pools")

        pools = machine.succeed("zpool list -H -o name,health").split("\n")
        assert pools == ["bulk\tONLINE", "fast\tONLINE", ""], f"the pools are {pools!r}"
        machine.succeed("zpool status fast | grep mirror-0")


    refusals = {
        "a second run": ("create-pools", "a pool named fast is already imported"),
        "a hard drive with a filesystem": ("mkfs.ext4 -q /dev/vdd", "/dev/vdd already holds data"),
        "a hard drive with data that blkid does not know": (
            "printf secret | dd of=/dev/vdd bs=1 seek=5000 conv=notrunc",
            "/dev/vdd holds data that blkid does not know",
        ),
        "an NVMe drive with a partition 3": ("sgdisk --new=3:0:+1G /dev/vdc", "partition 3 already exists on /dev/vdc"),
        "an NVMe drive without the system's partitions": (
            "sgdisk --zap-all /dev/vdc",
            "/dev/vdc has no system partition",
        ),
    }
    for name, (arrange, message) in refusals.items():
        with subtest(f"it refuses {name}, and changes no partition"):
            setup_test()
            machine.succeed(arrange, "udevadm settle")
            before = read_partitions()

            status, output = machine.execute("create-pools 2>&1")

            assert status == 1, f"create-pools exited {status}: {output}"
            assert f"create-pools: {message}" in output, f"create-pools printed {output!r}"
            after = read_partitions()
            assert after == before, f"the partitions went from {before} to {after}"
  '';
}
