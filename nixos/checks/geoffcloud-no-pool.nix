# geoffcloud's own NixOS configuration booted in a VM that has no pool disk, as the host is after it
# loses tank (docs/runbooks/restore-geoff-cloud.md). The VM imports the host's modules as they are, and mounts
# every entry of the host's fileSystems but the system disks', so a mount or a unit that needs the
# pool at boot fails the check. The runbook's starting state is the contract: the host boots and
# answers SSH, with k3s, imp-host and the atc daemon stopped, and nothing
# written into the empty mount points on the root disk.
#
# The VM differs from the host in four ways that are not about the pool. It has no drive that reports
# its health, so smartd and nvme-health, which then exit with an error, are off. It reaches no
# network, so imp-host-image fails its pull, host-build-lag fails its query of GitHub,
# prod-behind-main fails its fetch of the repo and boxxy-skills fails its own fetch; the check
# allows those failures by name.
# tailscaled-autoconnect is off: the VM's tailscaled has no node state, so tailscale up would wait
# out its start timeout, where the host's node state on its root disk logs it in.
# Its pool of 2 MiB hugetlb pages holds 64 pages, because the host's would take more than the VM's
# memory; the check compares the host's own pool size, which the host sets apart from impd's RAM
# budget, with its literal.
#
# The same boot checks that pool for imp guest memory: the boot reserves it whole with no pages on
# demand, a mapping with Firecracker's hugetlb flags draws its pages from it and gives them back on
# exit, and a mapping one page past it dies of SIGBUS, as a Firecracker guest would. It needs KVM: run `bun run test:nixos geoffcloud-no-pool`.
{
  nixpkgs,
  geoffcloud,
  geoffcloudModules,
}:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = pkgs.lib;
  # every mount but the system disks', which the VM's own root disk stands in for
  poolMounts = removeAttrs geoffcloud.config.fileSystems [
    "/"
    "/nix"
    "/boot"
    "/boot-fallback"
  ];
  stoppedServices = [
    "k3s"
    "imp-host"
    "atc-daemon"
  ];
  # maps PAGES 2 MiB pages as Firecracker maps hugetlb guest memory (MAP_PRIVATE, MAP_ANONYMOUS,
  # MAP_NORESERVE, MAP_HUGETLB and MAP_HUGE_2MB), writes one byte to each, and prints the kernel's
  # hugetlb counts while it holds them
  vmPoolPages = 64;
  mapHugetlb = pkgs.writeText "map-hugetlb.py" ''
    import json
    import mmap
    import sys

    size = int(sys.argv[1]) * 2 * 1024 * 1024
    flags = 0x02 | 0x20 | 0x4000 | 0x40000 | (21 << 26)
    memory = mmap.mmap(-1, size, flags=flags, prot=mmap.PROT_READ | mmap.PROT_WRITE)
    for offset in range(0, size, 2 * 1024 * 1024):
        memory[offset] = 1
    counts = dict(line.split(":") for line in open("/proc/meminfo") if line.startswith("HugePages_"))
    print(json.dumps({name: int(value) for name, value in counts.items()}, sort_keys=True))
  '';
in
pkgs.testers.runNixOSTest {
  name = "geoffcloud-no-pool";
  nodes.machine = {
    imports = geoffcloudModules;
    # the VM mounts virtualisation.fileSystems in place of fileSystems
    virtualisation.fileSystems = poolMounts;
    virtualisation.memorySize = 2048;
    virtualisation.cores = 2;
    systemd.services.tailscaled-autoconnect.enable = false;
    services.smartd.enable = lib.mkForce false;
    services.nvme-health.enable = lib.mkForce false;
    boot.kernel.sysctl."vm.nr_hugepages" = lib.mkForce vmPoolPages;
  };

  testScript = ''
    services = ${builtins.toJSON stoppedServices}
    mount_paths = ${builtins.toJSON (lib.attrNames poolMounts)}
    # the units that fail because the VM reaches no network; host-build-lag, prod-behind-main and
    # boxxy-skills run from timers, so they may not have run yet
    offline_failures = {"imp-host-image.service", "host-build-lag.service", "prod-behind-main.service", "boxxy-skills.service"}


    machine.wait_for_unit("multi-user.target")


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it boots to multi-user with sshd answering and no ordering cycle"):
        machine.wait_for_unit("sshd.service")
        machine.wait_for_open_port(22)

        _, state = machine.execute("systemctl is-system-running --wait")
        assert state.strip() == "degraded", f"the system is {state.strip()!r}"
        cycles = machine.succeed("journalctl -b -q --no-pager --grep 'ordering cycle' || true").strip()
        assert cycles == "", f"the boot has an ordering cycle: {cycles}"


    with subtest("it fails only the pool's import, beside the units the VM's lack of a network fails"):
        failed = set(machine.succeed("systemctl list-units --failed --plain --no-legend --full | cut -d' ' -f1").split())

        assert "zfs-import-tank.service" in failed, f"the failed units are {sorted(failed)}"
        assert failed - offline_failures == {"zfs-import-tank.service"}, f"the failed units are {sorted(failed)}"
        import_log = machine.succeed("journalctl -b -u zfs-import-tank.service --no-pager")
        assert "cannot import 'tank': no such pool available" in import_log, import_log


    with subtest("it never starts k3s, imp-host or the atc daemon"):
        states = machine.succeed(f"systemctl show -p ActiveState --value {' '.join(services)}").split()
        left_inactive = machine.succeed(f"systemctl show -p InactiveExitTimestampMonotonic --value {' '.join(services)}").split()

        assert states == ["inactive"] * len(services), f"the services are {states}"
        assert left_inactive == ["0"] * len(services), f"the services left inactive at {left_inactive}"


    with subtest("it mounts nothing of the pool and writes nothing into the mount points on the root disk"):
        mounted = machine.succeed(f"for path in {' '.join(mount_paths)}; do ! mountpoint -q $path || echo $path; done").split()
        left = machine.succeed(f"find {' '.join(mount_paths)} -mindepth 1 2>/dev/null | sort || true").split()

        assert mounted == [], f"mounted: {mounted}"
        assert left == [], f"the root disk holds {left}"


    with subtest("it sizes the host's pool of 2 MiB pages at 14 GiB for the imps"):
        host_pool = ${toString geoffcloud.config.boot.kernel.sysctl."vm.nr_hugepages"}

        assert host_pool == 7168, f"the host's pool holds {host_pool} pages"


    with subtest("it reserves the whole pool at boot and makes no page on demand"):
        reserved = machine.succeed("sysctl -n vm.nr_hugepages vm.nr_overcommit_hugepages").split()
        counts = machine.succeed("grep -E '^HugePages_(Total|Free|Surp):' /proc/meminfo").split()

        assert reserved == ["${toString vmPoolPages}", "0"], f"the pool and the cap are {reserved}"
        assert counts == ["HugePages_Total:", "${toString vmPoolPages}", "HugePages_Free:", "${toString vmPoolPages}", "HugePages_Surp:", "0"], counts


    with subtest("it backs a Firecracker-style hugetlb mapping from the pool and takes the pages back on exit"):
        held = machine.succeed("${pkgs.python3}/bin/python3 -I ${mapHugetlb} ${toString vmPoolPages}").strip()
        free = machine.succeed("sed -n 's/^HugePages_Free: *//p' /proc/meminfo").strip()

        assert held == '{"HugePages_Free": 0, "HugePages_Rsvd": 0, "HugePages_Surp": 0, "HugePages_Total": ${toString vmPoolPages}}', held
        assert free == "${toString vmPoolPages}", f"{free!r} pool pages are free after the mapping"


    with subtest("it kills a mapping one page past the pool with SIGBUS"):
        status, output = machine.execute("${pkgs.python3}/bin/python3 -I ${mapHugetlb} ${toString (vmPoolPages + 1)} 2>&1")

        assert status == 135, f"the mapping exited {status}: {output}"
  '';
}
