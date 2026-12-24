# Installs geoffcloud-ovh-staging onto two empty disks of the server's size as
# docs/runbooks/ovh-server.md does, with its real disko file, scripts and boot loader, and boots the
# result under UEFI. It then makes tank with create-tank, puts a file in it, installs again, and
# reads the file back. It also boots with each disk removed in turn.
#
# The VM differs from the server in three ways that are not about the layout. The disks are virtio
# disks, named by /dev/disk/by-id through a serial each, as the server's drives are by theirs. The
# firmware starts the disks themselves, with no network boot and no OVH loader before them. The
# install runs from a NixOS test VM, not nixos-anywhere's installer: it runs the same disko format
# and mount scripts and nixos-install, then exports the pools. It needs KVM: run
# `bun run test:nixos geoffcloud-ovh-reinstall-vm`.
{ nixpkgs, staging }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = pkgs.lib;
  # 512,110,190,592 bytes, the server's drives, in MiB; the images are sparse
  driveMiB = 488386;
  # the NIC's MAC on the server, so the VM's NIC takes the server's addresses
  mac = "d0:50:99:dd:5d:d5";

  installed = staging.extendModules {
    modules = [
      (
        { lib, modulesPath, ... }:
        {
          imports = [
            (modulesPath + "/testing/test-instrumentation.nix")
            (modulesPath + "/profiles/qemu-guest.nix")
          ];
          disko.devices.disk.a.device = lib.mkForce "/dev/disk/by-id/virtio-drive-a";
          disko.devices.disk.b.device = lib.mkForce "/dev/disk/by-id/virtio-drive-b";
          # the instrumentation turns predictable names off, which the server does not
          networking.usePredictableInterfaceNames = lib.mkForce true;
          # no tailnet to join, and no auth key
          systemd.services.tailscaled-autoconnect.enable = false;
          documentation.enable = false;
          # nixpkgs' source in the closure is most of an install's files, and no part of the layout
          nixpkgs.flake.setNixPath = false;
          nixpkgs.flake.setFlakeRegistry = false;
        }
      )
    ];
  };
  inherit (installed.config.system.build) toplevel formatScript mountScript;

  emptyDrive = serial: {
    size = driveMiB;
    driveConfig.deviceExtraOpts.serial = serial;
  };

  qemu =
    (import (nixpkgs + "/nixos/lib/qemu-common.nix") { inherit (pkgs) lib stdenv; }).qemuBinary
      pkgs.qemu_test;
in
pkgs.testers.runNixOSTest {
  name = "geoffcloud-ovh-reinstall-vm";

  nodes.installer = {
    virtualisation = {
      memorySize = 2048;
      cores = 4;
      # an image of the store reads far faster than the host's store over 9p, which the install copies
      useNixStoreImage = true;
      # the store's database, which nixos-install reads, needs a writable store
      writableStore = true;
      emptyDiskImages = [
        (emptyDrive "drive-a")
        (emptyDrive "drive-b")
      ];
      additionalPaths = [
        toplevel
        formatScript
        mountScript
      ];
    };
    boot.supportedFilesystems = [ "zfs" ];
    # not the staging system's, so the pool it boots was last imported elsewhere
    networking.hostId = "1f2e3d4c";
    nix.settings.substituters = lib.mkForce [ ];
    system.stateVersion = "26.05";
  };

  testScript = ''
    import base64
    import shlex

    proof = "a file that a reinstall keeps"


    def install():
        installer.succeed("${formatScript}")
        installer.succeed("${mountScript}")
        installer.succeed("nixos-install --no-root-passwd --no-channel-copy --system ${toplevel}", timeout=900)


    def export_pools():
        installer.succeed("umount -R /mnt && zpool export -a")


    def boot(name, drives):
        command = shlex.split("${qemu}") + [
            "-m", "2048",
            "-smp", "2",
            "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=${pkgs.OVMF.firmware}",
            "-drive", "if=pflash,format=raw,unit=1,readonly=on,file=${pkgs.OVMF.variables}",
            "-netdev", "user,id=wan,restrict=on",
            "-device", "virtio-net-pci,netdev=wan,mac=${mac},romfile=",
        ]
        # a boot with one drive leaves its image as it was, so the two halves of the mirrors never
        # part ways
        kept = "off" if len(drives) == 2 else "on"
        for index, drive in enumerate(drives):
            image = installer.state_dir / f"empty{ {'a': 0, 'b': 1}[drive] }.qcow2"
            command += [
                "-drive", f"file={image},id={drive},if=none,format=qcow2,snapshot={kept}",
                "-device", f"virtio-blk-pci,drive={drive},serial=drive-{drive},bootindex={index + 1}",
            ]
        machine = create_machine(start_command=" ".join(command), name=name)
        driver.machines_qemu.append(machine)
        machine.start()
        machine.wait_for_unit("multi-user.target", timeout=600)
        return machine


    def read_pool_state(machine, pool):
        return machine.succeed(f"zpool list -H -o health {pool}").strip()


    installer.start()
    installer.wait_for_unit("multi-user.target", timeout=600)


    with subtest("it installs the layout on two empty drives"):
        install()
        export_pools()
        installer.shutdown()


    with subtest("it boots from the drives under UEFI, on a mirrored root and two EFI partitions"):
        both = boot("installed", ["a", "b"])

        virt = both.succeed("systemd-detect-virt").strip()
        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"
        root = both.succeed("findmnt -n -o SOURCE /").strip()
        assert root == "rpool/root", f"the root is {root}"
        vdevs = both.succeed("zpool status -P rpool")
        assert "mirror-0" in vdevs, vdevs
        for esp in ["/boot", "/boot-fallback"]:
            both.succeed(f"mountpoint -q {esp}")
            both.succeed(f"test -s {esp}/EFI/BOOT/BOOTX64.EFI")
            both.succeed(f"ls {esp}/kernels | grep -q bzImage")


    with subtest("it shows its SSH host key's fingerprint on the console"):
        fingerprint = both.succeed("ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub").split()[1]

        # vcs1 is the text on the first virtual console, which the server's remote console shows
        both.wait_until_succeeds(f"grep -qF {shlex.quote(fingerprint)} /dev/vcs1", timeout=60)


    with subtest("it takes the server's addresses on the NIC with the server's MAC"):
        both.wait_until_succeeds("ip -6 route show default | grep -q wan0", timeout=60)
        addresses = both.succeed("ip -o addr show dev wan0 scope global")
        assert "51.161.199.147/24" in addresses, addresses
        assert "2402:1f00:8201:293::1/64" in addresses, addresses
        gateway = both.succeed("ip -4 route show default")
        assert "via 51.161.199.254 dev wan0" in gateway, gateway
        gateway6 = both.succeed("ip -6 route show default")
        assert "via 2402:1f00:8201:2ff:ff:ff:ff:ff dev wan0" in gateway6, gateway6


    with subtest("it makes partition 3 on both drives and the pool tank on them"):
        both.succeed("create-tank")

        sizes = both.succeed("lsblk -b -n -o SIZE /dev/disk/by-partlabel/tank-a /dev/disk/by-partlabel/tank-b").split()
        assert sizes == [str(370 * 1024**3)] * 2, f"partition 3 holds {sizes} bytes"
        properties = both.succeed("zfs get -H -o value mountpoint,compression,atime,xattr tank").split()
        assert properties == ["none", "lz4", "off", "sa"], properties
        pool = both.succeed("zpool get -H -o value ashift,compatibility tank").split()
        assert pool == ["12", "off"], pool
        assert "mirror-0" in both.succeed("zpool status tank")
        both.succeed("zfs create -o mountpoint=/proof tank/proof")
        both.succeed(f"echo {shlex.quote(proof)} > /proof/file && touch /root-marker && sync")


    with subtest("it refuses to run again, and changes nothing"):
        status, output = both.execute("create-tank 2>&1")

        assert status == 1, output
        assert output == "create-tank: a pool named tank is already imported\n", output
        both.shutdown()


    with subtest("it leaves tank unimported at boot"):
        both = boot("rebooted", ["a", "b"])

        pools = both.succeed("zpool list -H -o name").split()
        assert pools == ["rpool"], f"the imported pools are {pools}"


    with subtest("it refuses when tank is on the drives but not imported"):
        status, output = both.execute("create-tank 2>&1")

        assert status == 1, output
        assert output == "create-tank: a pool named tank is on these drives already; import it with 'zpool import tank'\n", output


    with subtest("it creates no pool where a partition that lost its table entry still holds data"):
        for drive in ["virtio-drive-a", "virtio-drive-b"]:
            both.succeed(f"sgdisk --delete=3 /dev/disk/by-id/{drive}")
            # tell the kernel too: the other partitions are in use, so it cannot reread the table
            both.succeed(f"partx --delete --nr 3 /dev/disk/by-id/{drive}")
        both.succeed("udevadm settle")

        status, output = both.execute("create-tank 2>&1")

        assert status == 1, output
        assert "already holds data, so no pool was created" in output, output
        both.succeed("zpool import tank")
        assert both.succeed("cat /proof/file") == f"{proof}\n"
        both.succeed("zpool export tank")
        both.shutdown()


    with subtest("it keeps tank and its file through a reinstall that recreates rpool"):
        installer.start()
        installer.wait_for_unit("multi-user.target", timeout=600)
        installer.succeed("bash ${../hosts/geoffcloud-ovh/destroy-rpool.sh}")
        install()
        export_pools()
        installer.shutdown()

        both = boot("reinstalled", ["a", "b"])
        both.fail("test -e /root-marker")
        both.succeed("zpool import tank")
        assert both.succeed("cat /proof/file") == f"{proof}\n"
        both.succeed("zpool export tank")
        both.shutdown()


    with subtest("it boots after a system with another host ID imported rpool last"):
        installer.start()
        installer.wait_for_unit("multi-user.target", timeout=600)
        installer.succeed("zpool import -f -N rpool && sync")
        # no export, so the pool stays marked as this host's
        installer.crash()

        both = boot("after_another_host", ["a", "b"])
        assert read_pool_state(both, "rpool") == "ONLINE"
        both.shutdown()


    for present, missing in [("a", "b"), ("b", "a")]:
        with subtest(f"it boots with drive {missing} removed"):
            alone = boot(f"only_{present}", [present])

            assert read_pool_state(alone, "rpool") == "DEGRADED"
            assert alone.succeed("findmnt -n -o SOURCE /").strip() == "rpool/root"
            alone.succeed("zpool import tank")
            assert read_pool_state(alone, "tank") == "DEGRADED"
            assert alone.succeed("cat /proof/file") == f"{proof}\n"

        with subtest(f"it updates the boot loader of drive {present} as the runbook does, with drive {missing} removed"):
            esp = {"a": "/boot", "b": "/boot-fallback"}[present]
            alone.succeed(f"rm {esp}/grub/grub.cfg {esp}/EFI/BOOT/BOOTX64.EFI {esp}/grub/state")

            # the installer stops at the missing EFI partition, so a switch fails
            status, output = alone.execute(
                "NIXOS_INSTALL_BOOTLOADER=1 /run/current-system/bin/switch-to-configuration boot 2>&1"
            )
            assert status != 0, output
            assert "installation of GRUB EFI into" in output, output

            # over stdin, as the runbook sends it
            with open("${../hosts/geoffcloud-ovh/install-boot-loader.sh}", "rb") as file:
                script = base64.b64encode(file.read()).decode()
            status, output = alone.execute(
                f"echo {script} | base64 -d | bash -s /run/current-system 2>&1"
            )
            assert status == 0, output
            assert f"installed {esp}\n" in output, output
            alone.succeed(f"test -s {esp}/grub/grub.cfg && test -s {esp}/EFI/BOOT/BOOTX64.EFI")
            alone.shutdown()
  '';
}
