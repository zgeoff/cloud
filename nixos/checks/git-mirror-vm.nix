# services.git-mirror on a booted VM, run as the host runs it, with a stand-in for imp-host: a unit
# named imp-host.service that holds a fresh network namespace, which git-mirror-netns binds to a
# path and gives the /32. Mirrors are made by hand, as the service makes them, because the VM has
# no GitHub. The cases check that git daemon cannot write the mirrors' directory, serves only an
# exported mirror, holds no capabilities, refuses a mirror whose last public check is over an hour
# old, and that only the service's user and the atc daemon's group reach the socket.
# It needs KVM: run `bun run test:nixos git-mirror-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  topology = import ../topology.nix;
  address = topology.gitMirror.address;
  port = toString topology.gitMirror.port;
  directory = topology.gitMirror.directory;
  socket = topology.gitMirror.socket;
  textfileDir = "/var/lib/textfile";
in
pkgs.testers.runNixOSTest {
  name = "git-mirror-vm";
  nodes.machine = {
    imports = [ ../modules/git-mirror.nix ];
    services.git-mirror = {
      enable = true;
      socketGroup = "atcfixture";
      dataset.enable = false;
      inherit textfileDir;
      impHostPidCommand = "${pkgs.systemd}/bin/systemctl show -P MainPID imp-host.service";
    };

    # the atc daemon's group, a member of it, and a user that is neither
    users.groups.atcfixture = { };
    users.users.atcuser = {
      isNormalUser = true;
      extraGroups = [ "atcfixture" ];
    };
    users.users.other.isNormalUser = true;

    # the dataset's mount, which the host makes from tank/git-mirror
    virtualisation.fileSystems.${directory} = {
      device = "none";
      fsType = "tmpfs";
    };

    systemd.tmpfiles.rules = [ "d ${textfileDir} 0755 root root -" ];

    # imp-host's container: a process in a network namespace of its own
    systemd.services.imp-host = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        Type = "exec";
        ExecStart = "${pkgs.util-linux}/bin/unshare --net ${pkgs.coreutils}/bin/sleep infinity";
      };
    };

    environment.systemPackages = [
      pkgs.git
      pkgs.curl
      pkgs.util-linux
    ];
  };

  testScript = ''
    directory = "${directory}"
    socket = "${socket}"
    url = "git://${address}:${port}/github.com/example-org"


    def impd_pid():
        return machine.succeed("systemctl show -P MainPID imp-host.service").strip()


    def in_imp_host(command):
        """a command in imp-host's network namespace, as root"""
        return machine.execute(f"nsenter -t {impd_pid()} -n -- {command} 2>&1")


    def make_mirror(name, exported, checked_ago_seconds):
        """a bare mirror with one commit, as the service leaves it"""
        path = f"{directory}/github.com/example-org/{name}.git"
        machine.succeed(f"runuser -u git-mirror -- mkdir -p {directory}/github.com/example-org")
        machine.succeed(
            f"runuser -u git-mirror -- sh -c '"
            f"git init -q --bare --initial-branch=main {path} && "
            f"git -C {path} config user.name fixture && git -C {path} config user.email f@example.org && "
            f"tree=$(git -C {path} hash-object -t tree -w /dev/null) && "
            f"commit=$(git -C {path} commit-tree $tree -m first) && "
            f"git -C {path} update-ref refs/heads/main $commit'"
        )
        if exported:
            machine.succeed(f"runuser -u git-mirror -- touch {path}/git-daemon-export-ok")
        if checked_ago_seconds is not None:
            machine.succeed(
                f"runuser -u git-mirror -- sh -c 'echo $(( $(date +%s) - {checked_ago_seconds} )) > {path}/public-check'"
            )
        return path


    machine.wait_for_unit("multi-user.target")


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it starts the service, the address step and git daemon, and puts the address on imp-host's loopback"):
        machine.wait_for_unit("git-mirror.service", timeout=60)
        machine.wait_for_unit("git-mirror-netns.service", timeout=60)
        machine.wait_for_unit("git-mirror-daemon.service", timeout=60)

        status, addresses = in_imp_host("ip -4 -o addr show dev lo")
        assert status == 0, addresses
        assert "${address}/32" in addresses, addresses

        host_addresses = machine.succeed("ip -4 -o addr show dev lo")
        assert "${address}" not in host_addresses, "the host's own loopback holds the address"


    with subtest("it serves an exported mirror whose public check is fresh"):
        make_mirror("fresh", True, 10)

        status, out = in_imp_host(f"git ls-remote {url}/fresh.git")
        assert status == 0, out
        assert "refs/heads/main" in out, out


    with subtest("it refuses a mirror that holds no git-daemon-export-ok"):
        make_mirror("unexported", False, 10)

        status, out = in_imp_host(f"git ls-remote {url}/unexported.git 2>&1")
        assert status != 0, out
        assert "refs/heads/main" not in out, out


    with subtest("it refuses a mirror whose last public check is over an hour old, and one with no check file"):
        make_mirror("stale", True, 3601)
        make_mirror("unchecked", True, None)

        for name in ["stale", "unchecked"]:
            status, out = in_imp_host(f"git ls-remote {url}/{name}.git 2>&1")
            assert status != 0, f"{name}: {out}"
            assert "refs/heads/main" not in out, f"{name}: {out}"

        make_mirror("edge", True, 3599)
        status, out = in_imp_host(f"git ls-remote {url}/edge.git")
        assert status == 0, out


    with subtest("it serves nothing outside the base path, and only upload-pack"):
        status, out = in_imp_host("git ls-remote git://${address}:${port}/etc 2>&1")
        assert status != 0, out
        status, out = in_imp_host("git ls-remote git://${address}:${port}/../etc 2>&1")
        assert status != 0, out

        path = "${directory}/github.com/example-org/fresh.git"
        status, out = in_imp_host(
            f"git -C /tmp -c protocol.version=0 push {url}/fresh.git HEAD:refs/heads/x 2>&1"
        )
        assert status != 0, out
        machine.succeed(f"runuser -u git-mirror -- git -C {path} for-each-ref --format=\'%(refname)\' | grep -x refs/heads/main")
        machine.fail(f"runuser -u git-mirror -- git -C {path} rev-parse --verify refs/heads/x")


    with subtest("it keeps git daemon from writing the mirrors' directory"):
        pid = machine.succeed("systemctl show -P MainPID git-mirror-daemon.service").strip()
        user = machine.succeed(f"ps -o user= -p {pid}").strip()
        assert user == "git-mirror-daemon", user

        status, out = machine.execute(f"nsenter -t {pid} -m -- touch ${directory}/probe 2>&1")
        assert status != 0, out
        assert "Read-only file system" in out, out
        machine.fail("test -e ${directory}/probe")

        status, out = machine.execute("runuser -u git-mirror-daemon -- touch ${directory}/probe 2>&1")
        assert status != 0, out
        assert "Permission denied" in out, out


    with subtest("it hides the rest of the host's data from git daemon"):
        pid = machine.succeed("systemctl show -P MainPID git-mirror-daemon.service").strip()

        status, out = machine.execute(f"nsenter -t {pid} -m -- ls /var/lib 2>&1")
        assert status == 0, out
        assert out.split() == ["git-mirror"], out


    with subtest("it holds no capabilities in the service and in git daemon"):
        for unit in ["git-mirror.service", "git-mirror-daemon.service"]:
            pid = machine.succeed(f"systemctl show -P MainPID {unit}").strip()
            caps = machine.succeed(f"grep '^Cap' /proc/{pid}/status")
            for line in caps.strip().split("\n"):
                name, value = line.split(":")
                if name in ("CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"):
                    assert int(value.strip(), 16) == 0, f"{unit} {line}"
            no_new_privileges = machine.succeed(f"grep '^NoNewPrivs' /proc/{pid}/status").split()[1]
            assert no_new_privileges == "1", f"{unit} may gain privileges"


    with subtest("it lets only the service's user and the atc group reach the socket"):
        request = (
            "curl -sS --max-time 20 --unix-socket " + socket + " -X POST "
            "-H 'content-type: application/json' "
            "-d '{\"json\":{\"url\":\"https://example.org/x\",\"ref\":\"main\"}}' http://git-mirror/fetch"
        )

        status, out = machine.execute(f"runuser -u atcuser -- {request} 2>&1")
        assert status == 0, out
        assert '"ok":false' in out.replace(" ", ""), out

        status, out = machine.execute(f"runuser -u git-mirror -- {request} 2>&1")
        assert status == 0, out

        for user in ["other", "git-mirror-daemon"]:
            status, out = machine.execute(f"runuser -u {user} -- {request} 2>&1")
            assert status != 0, f"{user}: {out}"
            assert "Could not connect to server" in out, f"{user}: {out}"
            assert "ok" not in out, f"{user}: {out}"

        listing = machine.succeed("stat -c '%a %U %G' " + socket + " $(dirname " + socket + ")")
        assert listing == "660 git-mirror atcfixture\n2750 git-mirror atcfixture\n", listing


    with subtest("it copies the service's metrics to the textfile directory"):
        machine.succeed("systemctl start git-mirror-metrics.service")

        metrics = machine.succeed("cat ${textfileDir}/git_mirror.prom")
        assert 'git_mirror_answers_total{outcome="invalid_url"} 2' in metrics, metrics
        assert "git_mirror_directory_bytes" in metrics, metrics


    with subtest("it restarts the address step and git daemon with imp-host, on the new namespace"):
        before = impd_pid()
        machine.succeed("systemctl restart imp-host.service")
        machine.wait_for_unit("git-mirror-netns.service", timeout=60)
        machine.wait_for_unit("git-mirror-daemon.service", timeout=60)

        assert impd_pid() != before, "imp-host kept its process"

        status, out = in_imp_host(f"git ls-remote {url}/fresh.git")
        assert status == 0, out
        assert "refs/heads/main" in out, out
  '';
}
