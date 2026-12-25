# services.pc-backup on a booted VM, run as the home server runs it, with real ZFS for the pool
# bulk on a disk of its own, and a second VM as the PC, whose restic reaches the repository over
# SSH. The key pairs are nixpkgs' test keys, never real ones. The server boots first with no pool,
# then again with it.
# It needs KVM: run `bun run test:nixos pc-backup-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  directory = "/var/lib/pc-backup";
  keys = import "${nixpkgs}/nixos/tests/ssh-keys.nix" pkgs;
in
pkgs.testers.runNixOSTest {
  name = "pc-backup-vm";
  nodes.server =
    { config, ... }:
    {
      imports = [ ../modules/pc-backup.nix ];
      services.pc-backup = {
        enable = true;
        clientPublicKey = keys.snakeOilEd25519PublicKey;
        quota = "200M";
      };

      # the module's mount, which the VM would otherwise drop
      virtualisation.fileSystems.${directory} = config.services.pc-backup.fileSystem;
      virtualisation.emptyDiskImages = [ 1024 ];
      boot.supportedFilesystems = [ "zfs" ];
      boot.zfs.extraPools = [ "bulk" ];
      boot.zfs.devNodes = "/dev";
      networking.hostId = "0badc0de";

      services.openssh.enable = true;
      # the owner's key, which reads the repository as root when the PC's is lost
      users.users.root.openssh.authorizedKeys.keys = [ keys.snakeOilPublicKey ];
    };

  nodes.client = {
    environment.systemPackages = [
      pkgs.openssh
      pkgs.restic
    ];
  };

  testScript = ''
    import json

    directory = "${directory}"
    repository = f"{directory}/repo"
    ssh = "ssh -i /root/key -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
    # as the PC runs it: the server's forced command ignores what follows the SSH command
    restic_command = (
        "env RESTIC_PASSWORD=fixture-password restic --no-cache "
        f"-o rclone.program='{ssh} pc-backup@server' -r rclone:pc"
    )
    # in a session of its own: restic hands its terminal to the SSH it starts, which would kill the
    # test driver's shell
    restic = f"setsid -w {restic_command}"


    # restic retries a dead rclone for minutes, so a run that must fail gets a time limit
    def run_refused(args):
        return client.execute(f"setsid -w timeout 90 {restic_command} {args} 2>&1")


    def snapshot_ids():
        return [each["id"] for each in json.loads(client.succeed(f"{restic} snapshots --json"))]


    def back_up(contents):
        client.succeed(f"mkdir -p /root/documents && echo '{contents}' > /root/documents/note")
        client.succeed(f"{restic} backup /root/documents")


    # an empty repository directory on the mounted dataset, and a PC with nothing to back up
    def setup_test():
        server.wait_until_fails("pgrep -u pc-backup rclone", timeout=60)
        server.succeed(f"find {repository} -mindepth 1 -delete")
        client.succeed("rm -rf /root/documents /root/restored /root/as-root")


    def setup_repository(contents):
        setup_test()
        client.succeed(f"{restic} init")
        back_up(contents)


    start_all()
    server.wait_for_unit("multi-user.target", timeout=600)
    client.wait_for_unit("multi-user.target", timeout=600)
    client.succeed("install -m 0600 ${keys.snakeOilEd25519PrivateKey} /root/key")
    client.succeed(
        "install -D -m 0600 ${keys.snakeOilPrivateKey} /root/.ssh/id_ecdsa",
        "printf 'StrictHostKeyChecking accept-new\n' > /root/.ssh/config",
    )
    server.wait_for_open_port(22, timeout=120)


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = server.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it fails with no pool, and writes nothing under the mount point"):
        server.fail("zpool list bulk")

        status, out = client.execute(f"timeout 60 {ssh} pc-backup@server true </dev/null 2>&1")
        assert status == 1, (status, out)
        assert f"pc-backup: {directory} is not mounted" in out, out
        status, out = run_refused("init")
        assert status != 0, out
        assert f"pc-backup: {directory} is not mounted" in out, out

        server.fail(f"findmnt {directory}")
        status, out = server.execute(f"ls -A {directory} 2>/dev/null")
        assert out == "", out


    with subtest("it makes the dataset with its quota, mounts it at boot and hands the user the repository alone"):
        server.succeed("zpool create -O mountpoint=none bulk /dev/vdb")
        server.shutdown()
        server.start()
        server.wait_for_unit("multi-user.target", timeout=600)
        server.wait_for_open_port(22, timeout=120)
        server.wait_until_succeeds(f"test -d {repository}", timeout=120)

        mounted = server.succeed(f"findmnt -n -o SOURCE,FSTYPE {directory}")
        assert mounted.split() == ["bulk/pc-backup", "zfs"], mounted
        waited = server.succeed("systemctl show -P After multi-user.target").split()
        assert "pc-backup-dataset.service" not in waited, waited
        quota = server.succeed("zfs get -H -o value quota bulk/pc-backup").strip()
        assert quota == "200M", quota
        owners = server.succeed(f"stat -c '%a %U %G' {directory} {repository}").splitlines()
        assert owners == ["755 root root", "700 pc-backup pc-backup"], owners


    with subtest("it empties the repository and the PC's files for the next case"):
        client.succeed(f"{restic} init")
        back_up("leftover")
        client.succeed(f"{restic} restore latest --target /root/restored")

        setup_test()

        assert server.succeed(f"ls -A {repository}") == "", "the repository kept files"
        client.fail("test -e /root/documents")
        client.fail("test -e /root/restored")


    with subtest("it takes a backup through the forced command and gives the file back"):
        setup_test()
        client.succeed(f"{restic} init")

        back_up("first draft")
        client.succeed(f"{restic} restore latest --target /root/restored")

        restored = client.succeed("cat /root/restored/root/documents/note")
        assert restored == "first draft\n", restored


    with subtest("it refuses to forget a snapshot, and keeps it"):
        setup_repository("first draft")
        [first] = snapshot_ids()

        status, out = run_refused(f"forget {first} --prune")

        assert status != 0, out
        assert "403" in out, out
        assert snapshot_ids() == [first], snapshot_ids()


    with subtest("it runs rclone for a command that asks for something else"):
        setup_test()
        status, out = client.execute(
            f"timeout 60 {ssh} pc-backup@server 'cat /etc/passwd; touch /tmp/ran' </dev/null"
        )
        assert status == 0, (status, out)
        assert out == "", out
        server.fail("find /tmp -name ran | grep .")

        client.succeed(
            "systemd-run --unit=held /bin/sh -c "
            f"'/run/current-system/sw/bin/sleep infinity | /run/current-system/sw/bin/{ssh} pc-backup@server id'"
        )
        running = server.wait_until_succeeds("pgrep -u pc-backup -a rclone", timeout=60)
        assert f"serve restic --stdio --append-only {repository}" in running, running
        client.succeed("systemctl stop held.service")
        server.wait_until_fails("pgrep -u pc-backup rclone", timeout=60)


    with subtest("it refuses a second session while a backup runs, and serves it after"):
        setup_test()
        client.succeed(f"{restic} init")
        # restic holds its session while it waits for the rest of its input
        client.succeed(
            "systemd-run --unit=first --remain-after-exit --setenv=PATH=/run/current-system/sw/bin "
            f'/bin/sh -c "(echo fixture; exec sleep infinity) | {restic_command} backup --stdin"'
        )
        try:
            server.wait_until_fails(f"flock --nonblock {repository} true", timeout=60)
            status, out = run_refused("snapshots")
        finally:
            # ends the first backup when the refusal fails too, so the next case starts clean
            client.execute("pkill -x sleep")

        assert status == 1, (status, out)
        assert "pc-backup: another session has the repository" in out, out
        server.wait_until_succeeds(f"flock --nonblock {repository} true", timeout=60)
        client.wait_until_succeeds("test $(systemctl show -P SubState first.service) = exited", timeout=60)
        status, out = client.execute(f"timeout 90 {ssh} pc-backup@server true </dev/null 2>&1")
        assert status == 0, (status, out)
        assert len(snapshot_ids()) == 1, snapshot_ids()


    with subtest("it refuses a port forward in either direction, and a terminal"):
        setup_test()
        status, out = client.execute(f"timeout 60 {ssh} -W localhost:22 pc-backup@server </dev/null 2>&1")
        assert status != 0, out
        assert "administratively prohibited" in out, out

        status, out = client.execute(
            f"timeout 60 {ssh} -o ExitOnForwardFailure=yes -R 2222:localhost:22 pc-backup@server </dev/null 2>&1"
        )
        assert status != 0, out
        assert "remote port forwarding failed" in out, out

        status, out = client.execute(f"timeout 60 {ssh} -tt pc-backup@server </dev/null 2>&1")
        assert "PTY allocation request failed" in out, out

        settings = server.succeed("sshd -T -C user=pc-backup,host=client,addr=192.168.1.1").lower().splitlines()
        assert "disableforwarding yes" in settings, settings
        assert "permittty no" in settings, settings
        assert "clientaliveinterval 30" in settings, settings
        assert "clientalivecountmax 4" in settings, settings


    with subtest("it lets root prune as the backups' user, and takes backups after"):
        setup_repository("first draft")
        back_up("second draft")
        [_, second] = snapshot_ids()

        server.succeed(
            "RESTIC_PASSWORD=fixture-password runuser -u pc-backup -- "
            f"restic --no-cache -r {repository} forget --keep-last 1 --prune"
        )

        assert snapshot_ids() == [second], snapshot_ids()
        back_up("third draft")
        assert len(snapshot_ids()) == 2, snapshot_ids()


    with subtest("it lets root list and restore over SFTP with no lock, and leaves no file of its own"):
        setup_repository("first draft")
        sftp = (
            "setsid -w env RESTIC_PASSWORD=fixture-password restic --no-cache "
            f"-r sftp:root@server:{repository} --no-lock"
        )

        [listed] = json.loads(client.succeed(f"{sftp} snapshots --json"))
        client.succeed(f"{sftp} restore {listed['id']} --target /root/as-root")

        restored = client.succeed("cat /root/as-root/root/documents/note")
        assert restored == "first draft\n", restored
        foreign = server.succeed(f"find {repository} ! -user pc-backup")
        assert foreign == "", foreign


    with subtest("it fails once the dataset is unmounted, and writes nothing under the mount point"):
        setup_repository("first draft")
        # masked, because an SSH login would otherwise start the mount again
        server.succeed(
            "systemctl stop pc-backup-dataset.service",
            "systemctl mask --runtime pc-backup-dataset.service",
        )
        server.fail(f"findmnt {directory}")

        status, out = run_refused("backup /root/documents")

        assert status != 0, out
        assert f"pc-backup: {directory} is not mounted" in out, out
        server.fail(f"findmnt {directory}")
        under = server.succeed(f"ls -A {directory}")
        assert under == "", under
  '';
}
