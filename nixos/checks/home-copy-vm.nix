# The nightly copy to the home server, with both real modules (modules/home-copy-sender.nix and
# modules/home-copy-receiver.nix), in two NixOS VMs: `source` holds an encrypted pool tank laid out
# as geoffcloud's, and `home` holds the pool bulk. One journey whose subtests run in order, on
# throwaway keys. It needs KVM: run `bun run test:nixos home-copy-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = pkgs.lib;
  sshKeys = import "${nixpkgs}/nixos/tests/ssh-keys.nix" pkgs;
  # 64 hex characters, as keyformat=hex needs; a fixed value, never the host's key
  throwawayKey = lib.strings.replicate 8 "0f1e2d3c";

  # a database copy that, while /var/lib/fail-database-copy exists, fails its integrity check: it
  # leaves its directory behind, as copy-impd-db-host does (nixos/packages/impd-db-tools)
  databaseCopy = pkgs.writeShellScript "database-copy" ''
    set -eu
    directory=/root/imp-db-backups/$1-$(date -u +%Y%m%dT%H%M%S)
    mkdir "$directory"
    echo "copy of $(date -u +%s.%N)" > "$directory/imp.sqlite"
    integrity=ok
    if [ -e /var/lib/fail-database-copy ]; then integrity="row 1 missing from index"; fi
    echo "integrity $integrity" > "$directory/COPY-INFO"
    test "$integrity" = ok
  '';

  zfsNode = hostId: {
    networking.hostId = hostId;
    boot.supportedFilesystems = [ "zfs" ];
    boot.zfs.forceImportRoot = false;
    virtualisation.emptyDiskImages = [ 4096 ];
    virtualisation.memorySize = 2048;
    virtualisation.cores = 2;
    # the retention subtest sets the clock by hand
    services.timesyncd.enable = false;
  };
in
pkgs.testers.runNixOSTest {
  name = "home-copy";

  nodes.source = {
    imports = [
      ../modules/home-copy-sender.nix
      (zfsNode "5ca71846")
    ];
    services.home-copy-sender = {
      enable = true;
      receiver.address = "home";
      receiver.hostPublicKey = sshKeys.snakeOilEd25519PublicKey;
      sshKeyFile = "/var/lib/home-copy-test/ssh-key";
      # the home VM has no pool fast until a subtest makes one
      pools = [
        "bulk"
        "fast"
      ];
      databaseCopyCommand = [
        "${databaseCopy}"
        "nightly"
      ];
    };
    # the subtests start the unit more often than systemd's start limit allows
    systemd.services.home-copy-sender.startLimitIntervalSec = 0;
  };

  nodes.home = {
    imports = [
      ../modules/home-copy-receiver.nix
      (zfsNode "c7d4190e")
    ];
    services.openssh = {
      enable = true;
      hostKeys = [
        {
          path = "/etc/ssh/snakeoil_ed25519";
          type = "ed25519";
        }
      ];
    };
    environment.etc."ssh/snakeoil_ed25519" = {
      source = sshKeys.snakeOilEd25519PrivateKey;
      mode = "0600";
    };
    services.home-copy-receiver = {
      enable = true;
      senderPublicKey = sshKeys.snakeOilPublicKey;
      # the probe names take streams that carry properties, which the sender never sends
      datasets = [
        "host-secrets"
        "imp-db-backups"
        "rancher"
        "probe-filesystem"
        "probe-volume"
      ];
      pools = [
        "bulk"
        "fast"
      ];
      quota = "3G";
    };
  };

  testScript = ''
    key = "${throwawayKey}"
    datasets = ["host-secrets", "imp-db-backups", "rancher"]
    metrics_file = "/var/lib/node-exporter/textfile/home_copy.prom"
    # the sender's own connection, for the commands a subtest sends by hand
    backup_ssh = (
        "ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null"
        " -o IdentitiesOnly=yes -i /var/lib/home-copy-test/ssh-key"
    )
    operator_ssh = "ssh -o BatchMode=yes -o StrictHostKeyChecking=no -i /root/operator"


    def lines(machine, command):
        return machine.succeed(command).split()


    def copies(dataset, parent="bulk/geoffcloud"):
        """the snapshot names of a copy on home, oldest first"""
        names = lines(home, f"zfs list -H -o name -t snapshot -s createtxg -d 1 {parent}/{dataset}")
        return [name.split("@")[1] for name in names]


    def all_copies():
        return {dataset: copies(dataset) for dataset in datasets}


    def bookmarks(dataset):
        names = lines(source, f"zfs list -H -o name -t bookmark -s createtxg -d 1 tank/cloud/{dataset}")
        return [name.split("#")[1] for name in names]


    def leftover_snapshots():
        return [name for name in lines(source, "zfs list -H -o name -t snapshot -r tank") if "@home-copy-" in name]


    def metrics():
        samples = {}
        for line in source.succeed(f"cat {metrics_file}").splitlines():
            if not line.startswith("#"):
                name, value = line.rsplit(" ", 1)
                samples[name] = int(value)
        return samples


    def copied_at(dataset):
        return metrics()[f'home_copy_last_success_timestamp_seconds{{dataset="{dataset}"}}']


    def pool_health():
        samples = metrics()
        return {pool: samples[f'home_pool_healthy{{pool="{pool}"}}'] for pool in ["bulk", "fast"]}


    def journal():
        """the log of the sender's last run"""
        invocation = source.succeed("systemctl show -p InvocationID --value home-copy-sender.service").strip()
        return source.succeed(f"journalctl -o cat _SYSTEMD_INVOCATION_ID={invocation}")


    def run():
        """one run of the sender's unit; a snapshot's name has a resolution of one second"""
        source.succeed("sleep 1")
        status, _ = source.execute("systemctl start home-copy-sender.service")
        return status == 0


    def run_well():
        assert run(), journal()


    def run_badly():
        assert not run(), journal()


    def checksums(machine, directory):
        return machine.succeed(f"cd {directory} && find . -type f ! -path './lost+found/*' -print0 | sort -z | xargs -0 sha256sum")


    def cut_the_first_transfer():
        """start a run over a slow link, and kill the receiver's SSH session in mid-receive"""
        source.succeed("sleep 1")
        source.succeed("tc qdisc add dev eth1 root tbf rate 20mbit burst 32kbit latency 400ms")
        home.succeed("zpool sync bulk && echo $(($(zpool get -H -p -o value allocated bulk) + 8000000)) > /run/allocated-before-cut")
        source.succeed("systemctl start --no-block home-copy-sender.service")
        home.wait_until_succeeds("pgrep -f '^zfs receive .*bulk/geoffcloud/host-secrets@'", timeout=120)
        # the copy's dataset takes up pool space only once the stream's data is arriving
        home.wait_until_succeeds(
            "test $(zpool get -H -p -o value allocated bulk) -gt $(cat /run/allocated-before-cut)", timeout=120
        )
        home.succeed("pkill -KILL -f sshd-session")
        source.wait_until_succeeds('test "$(systemctl show -p ActiveState --value home-copy-sender.service)" != activating', timeout=600)
        source.succeed("tc qdisc del dev eth1 root")


    start_all()
    source.wait_for_unit("multi-user.target", timeout=300)
    home.wait_for_unit("multi-user.target", timeout=300)
    home.wait_for_unit("sshd.service", timeout=300)


    with subtest("it boots both VMs under KVM, not QEMU's emulation"):
        assert [machine.succeed("systemd-detect-virt").strip() for machine in [source, home]] == ["kvm", "kvm"]


    with subtest("it runs daily at 03:30 in Melbourne, and catches up a missed run"):
        timer = source.succeed("systemctl cat home-copy-sender.timer")
        assert "OnCalendar=*-*-* 03:30:00 Australia/Melbourne\n" in timer and "Persistent=true\n" in timer, timer
        unit = source.succeed("systemctl cat home-copy-sender.service")
        assert "TimeoutStartSec=10h\n" in unit and "RequiresMountsFor=/var/lib/home-copy-test\n" in unit, unit
        # a jump of the clock must not start a run of its own
        source.succeed("systemctl stop home-copy-sender.timer")


    home.succeed("zpool create -O mountpoint=none bulk /dev/vdb")
    source.succeed("zpool create -O mountpoint=none -O compression=lz4 tank /dev/vdb")
    source.succeed("install -d -m 0700 /var/lib/zfs-keys /var/lib/home-copy-test")
    source.succeed(f"printf '%s' {key} > /var/lib/zfs-keys/tank.key")
    source.succeed("install -m 0600 ${sshKeys.snakeOilPrivateKey} /var/lib/home-copy-test/ssh-key")
    source.succeed("ssh-keygen -q -t ed25519 -N \"\" -f /root/operator")
    operator_key = source.succeed("cat /root/operator.pub").strip()
    home.succeed(f"install -d -m 0700 /root/.ssh && echo '{operator_key}' >> /root/.ssh/authorized_keys")
    source.succeed(
        "zfs create -o encryption=aes-256-gcm -o keyformat=hex"
        " -o keylocation=file:///var/lib/zfs-keys/tank.key -o mountpoint=none tank/cloud"
    )
    source.succeed("zfs create -o mountpoint=/mnt/host-secrets tank/cloud/host-secrets")
    source.succeed("zfs create -o mountpoint=/root/imp-db-backups tank/cloud/imp-db-backups")
    # fully reserved, as geoffcloud's is
    source.succeed("zfs create -V 256M tank/cloud/rancher")
    source.succeed("udevadm settle && mkfs.ext4 -q /dev/zvol/tank/cloud/rancher")
    source.succeed("mkdir -p /mnt/rancher && mount /dev/zvol/tank/cloud/rancher /mnt/rancher")
    source.succeed("echo first-secret > /mnt/host-secrets/secret && echo first-state > /mnt/rancher/state && sync")


    with subtest("it sends a full copy of a filesystem and of a zvol, then an incremental one"):
        run_well()
        first = all_copies()
        assert [len(names) for names in first.values()] == [1, 1, 1], first
        assert first["host-secrets"] == first["imp-db-backups"] == first["rancher"], first

        source.succeed("echo second-secret > /mnt/host-secrets/secret && echo second-state > /mnt/rancher/state && sync")
        run_well()

        # a receive takes no full stream into an existing copy without -F, so a second snapshot
        # proves the send was incremental
        second = all_copies()
        assert [len(names) for names in second.values()] == [2, 2, 2], second
        newest = second["rancher"][-1]
        assert [bookmarks(dataset)[-1] for dataset in datasets] == [newest] * 3
        assert leftover_snapshots() == []
        assert pool_health() == {"bulk": 1, "fast": 0}
        samples = metrics()
        assert samples["home_copy_last_run_timestamp_seconds"] >= copied_at("rancher")
        assert samples["home_copy_database_last_success_timestamp_seconds"] > 0


    with subtest("it keeps the copies with no key loaded, nothing mounted, no volume device and nothing reserved"):
        for dataset in datasets:
            state = lines(home, f"zfs get -H -o value keystatus,refreservation,reservation bulk/geoffcloud/{dataset}")
            assert state == ["unavailable", "none", "none"], f"{dataset}: {state}"
        assert lines(home, "zfs get -H -o value mounted bulk/geoffcloud/host-secrets bulk/geoffcloud/imp-db-backups") == ["no", "no"]
        assert home.succeed("findmnt -rn -t zfs || true") == ""
        home.succeed("udevadm settle")
        assert home.succeed("ls /dev/zd* /dev/zvol 2> /dev/null || true") == ""
        assert lines(home, "zfs get -H -o value quota,mountpoint,canmount,volmode bulk/geoffcloud") == ["3G", "none", "off", "none"]


    with subtest("it sets the quota again at the next receive"):
        home.succeed("zfs set quota=none bulk/geoffcloud")
        run_well()
        assert lines(home, "zfs get -H -o value quota bulk/geoffcloud") == ["3G"]


    with subtest("it restores a filesystem and a zvol, sent back raw under a new name and opened with the key file"):
        newest = copies("rancher")[-1]
        for dataset in ["host-secrets", "rancher"]:
            source.succeed(
                f"set -o pipefail; {operator_ssh} root@home zfs send -w bulk/geoffcloud/{dataset}@{newest}"
                f" | zfs receive -u tank/restored-{dataset}"
            )
            source.succeed(f"zfs load-key -L file:///var/lib/zfs-keys/tank.key tank/restored-{dataset}")
            guids = lines(
                source,
                f"zfs get -H -o value guid tank/restored-{dataset}@{newest} 'tank/cloud/{dataset}#{newest}'",
            )
            assert guids[0] == guids[1], guids

        source.succeed("zfs set mountpoint=/mnt/restored-secrets tank/restored-host-secrets")
        source.succeed("mountpoint -q /mnt/restored-secrets || zfs mount tank/restored-host-secrets")
        source.succeed("udevadm settle && mkdir -p /mnt/restored-rancher")
        source.succeed("mount -o ro /dev/zvol/tank/restored-rancher /mnt/restored-rancher")

        assert checksums(source, "/mnt/restored-secrets") == checksums(source, "/mnt/host-secrets")
        assert checksums(source, "/mnt/restored-rancher") == checksums(source, "/mnt/rancher")
        source.succeed("umount /mnt/restored-rancher")
        source.succeed("zfs destroy -r tank/restored-host-secrets && zfs destroy -r tank/restored-rancher")


    with subtest("it restores on the receiver as the runbook says, and leaves the copy locked"):
        newest = copies("rancher")[-1]
        home.succeed(f"printf '%s' {key} > /run/home-copy-restore.key")
        home.succeed("zfs create -p -o mountpoint=none bulk/restore")
        home.succeed(f"set -o pipefail; zfs send -w bulk/geoffcloud/rancher@{newest} | zfs receive -u bulk/restore/rancher")
        home.succeed("zfs load-key -L file:///run/home-copy-restore.key bulk/restore/rancher")
        guids = lines(home, f"zfs get -H -o value guid bulk/geoffcloud/rancher@{newest} bulk/restore/rancher@{newest}")
        assert guids[0] == guids[1], guids
        home.succeed("udevadm settle && mkdir -p /mnt/restore && mount -o ro /dev/zvol/bulk/restore/rancher /mnt/restore")

        assert home.succeed("cat /mnt/restore/state") == "second-state\n"
        assert lines(home, "zfs get -H -o value keystatus bulk/geoffcloud/rancher") == ["unavailable"]
        home.succeed("umount /mnt/restore && zfs unload-key bulk/restore/rancher")

        home.succeed(f"set -o pipefail; zfs send -w bulk/geoffcloud/host-secrets@{newest} | zfs receive -u bulk/restore/host-secrets")
        home.succeed("zfs load-key -L file:///run/home-copy-restore.key bulk/restore/host-secrets")
        home.succeed("zfs set mountpoint=legacy bulk/restore/host-secrets && mount -t zfs -o ro bulk/restore/host-secrets /mnt/restore")

        assert home.succeed("cat /mnt/restore/secret") == "second-secret\n"
        home.succeed("umount /mnt/restore && zfs unload-key bulk/restore/host-secrets && zfs destroy -r bulk/restore")
        home.succeed("rm /run/home-copy-restore.key")


    with subtest("it gives the backup key no shell, no other dataset and no forwarded port"):
        refusal = "home-copy-receiver: refused; this key runs only newest <dataset>, receive <dataset> <snapshot name> and pools\n"
        refused = [
            "",
            "id",
            "newest other",
            "newest ../host-secrets",
            "newest host-secrets; id",
            "newest $(id)",
            "receive other home-copy-20260101T000000Z",
            "receive host-secrets manual",
            "receive host-secrets home-copy-20260101T000000Z extra",
            "pools; id",
        ]
        for command in refused:
            status, output = source.execute(f"{backup_ssh} root@home '{command}' 2>&1 < /dev/null")
            assert status == 2 and output.endswith(refusal), f"{command!r} exited {status}: {output}"

        status, output = source.execute(f"{backup_ssh} -W 127.0.0.1:22 root@home 2>&1 < /dev/null")
        assert status != 0 and "administratively prohibited" in output, f"{status}: {output}"
        status, output = source.execute(
            f"{backup_ssh} -o ExitOnForwardFailure=yes -R 2222:127.0.0.1:22 root@home pools 2>&1 < /dev/null"
        )
        assert status != 0 and "remote port forwarding failed" in output, f"{status}: {output}"
        # the server forwards for a key without the restriction, so the refusals are the key's own
        banner = source.succeed(f"{operator_ssh} -W 127.0.0.1:22 root@home < /dev/null || true")
        assert banner.startswith("SSH-2.0-"), banner


    with subtest("it takes no mountpoint, volume device or reservation from a stream that carries them"):
        source.succeed("zfs create -o mountpoint=none tank/probe")
        source.succeed(
            "zfs create -o mountpoint=/mnt/probe -o reservation=8M -o refreservation=8M -o volmode=default tank/probe/filesystem"
        )
        source.succeed("zfs create -V 16M -o reservation=24M -o refreservation=20M -o volmode=dev tank/probe/volume")

        def send_with_properties(kind, snapshot, base=""):
            source.succeed(f"zfs snapshot tank/probe/{kind}@{snapshot}")
            incremental = f"-i @{base}" if base else ""
            source.succeed(
                f"set -o pipefail; zfs send -p {incremental} tank/probe/{kind}@{snapshot}"
                f" | {backup_ssh} root@home 'receive probe-{kind} {snapshot}'"
            )

        def received_properties(kind):
            names = "reservation,refreservation,volmode" + (",mountpoint" if kind == "filesystem" else "")
            return lines(home, f"zfs get -H -o value {names} bulk/geoffcloud/probe-{kind}")

        try:
            for base, snapshot in [("", "home-copy-20260101T000000Z"), ("home-copy-20260101T000000Z", "home-copy-20260102T000000Z")]:
                send_with_properties("filesystem", snapshot, base)
                send_with_properties("volume", snapshot, base)

                assert received_properties("filesystem") == ["none", "none", "none", "none"], received_properties("filesystem")
                assert received_properties("volume") == ["none", "none", "none"], received_properties("volume")
                home.succeed("udevadm settle")
                assert home.succeed("ls /dev/zd* /dev/zvol 2> /dev/null || true") == ""
                assert home.succeed("findmnt -rn -t zfs || true") == ""
        finally:
            home.succeed("zfs destroy -r bulk/geoffcloud/probe-filesystem; zfs destroy -r bulk/geoffcloud/probe-volume; true")
            source.succeed("zfs destroy -r tank/probe")


    with subtest("it refuses an unencrypted dataset, and sends the receiver nothing"):
        before = all_copies()
        source.succeed("zfs create -o mountpoint=none tank/plain")
        for dataset in datasets:
            source.succeed(f"zfs create tank/plain/{dataset}")
        source.succeed("mkdir -p /run/systemd/system/home-copy-sender.service.d")
        source.succeed("printf '[Service]\\nEnvironment=ENCRYPTION_ROOT=tank/plain\\n' > /run/systemd/system/home-copy-sender.service.d/plain.conf")
        source.succeed("systemctl daemon-reload")

        run_badly()

        log = journal()
        for dataset in datasets:
            assert f"home-copy: tank/plain/{dataset} is not encrypted, so it is not sent\n" in log, log
        assert all_copies() == before
        source.succeed("rm -r /run/systemd/system/home-copy-sender.service.d && systemctl daemon-reload")


    with subtest("it fails with the receiver unreachable, holds no snapshot, and then sends from the last common bookmark"):
        before = all_copies()
        copied = copied_at("rancher")
        home.succeed("systemctl stop sshd.service")

        run_badly()

        assert leftover_snapshots() == []
        assert copied_at("rancher") == copied
        assert pool_health() == {"bulk": 0, "fast": 0}
        missed = bookmarks("rancher")[-1]
        assert missed not in before["rancher"]

        home.succeed("systemctl start sshd.service")
        run_well()
        after = all_copies()
        assert [after[dataset][:-1] for dataset in datasets] == [before[dataset] for dataset in datasets], after
        assert missed not in after["rancher"]


    with subtest("it sends nothing to a receiver whose host key is not the pinned one"):
        before = all_copies()
        source.succeed("echo \"home-copy $(cat /root/operator.pub)\" > /root/other-host")
        source.succeed("mkdir -p /run/systemd/system/home-copy-sender.service.d")
        source.succeed("printf '[Service]\\nEnvironment=KNOWN_HOSTS=/root/other-host\\n' > /run/systemd/system/home-copy-sender.service.d/pin.conf")
        source.succeed("systemctl daemon-reload")

        run_badly()

        assert "Host key verification failed." in journal(), journal()
        assert all_copies() == before
        source.succeed("rm -r /run/systemd/system/home-copy-sender.service.d && systemctl daemon-reload")


    with subtest("it keeps the earlier copies whole when the connection is cut in mid-send"):
        before = all_copies()
        copied = copied_at("host-secrets")
        source.succeed("dd if=/dev/urandom of=/mnt/host-secrets/large bs=1M count=100 status=none && sync")

        cut_the_first_transfer()

        assert copies("host-secrets") == before["host-secrets"]
        assert copied_at("host-secrets") == copied
        assert leftover_snapshots() == []
        run_well()
        assert copies("host-secrets")[:-1] == before["host-secrets"]


    with subtest("it fails the run when its snapshot cannot be destroyed, and the next run destroys it"):
        source.succeed("dd if=/dev/urandom of=/mnt/host-secrets/large bs=1M count=30 status=none && sync")
        source.succeed("sleep 1")
        source.succeed("tc qdisc add dev eth1 root tbf rate 20mbit burst 32kbit latency 400ms")
        source.succeed("systemctl start --no-block home-copy-sender.service")
        home.wait_until_succeeds("pgrep -f '^zfs receive .*bulk/geoffcloud/host-secrets@'", timeout=120)
        [held] = [name for name in leftover_snapshots() if name.startswith("tank/cloud/host-secrets@")]
        source.succeed(f"zfs hold keep {held}")
        source.wait_until_succeeds('test "$(systemctl show -p ActiveState --value home-copy-sender.service)" != activating', timeout=600)
        source.succeed("tc qdisc del dev eth1 root")

        try:
            result = source.succeed("systemctl show -p Result --value home-copy-sender.service")
            assert result == "exit-code\n", f"{result}{journal()}"
            assert f"home-copy: could not destroy tank/cloud@{held.split('@')[1]}" in journal(), journal()
            assert held in leftover_snapshots()
        finally:
            source.succeed(f"zfs release keep {held}")

        run_well()
        assert leftover_snapshots() == []


    with subtest("it fails a dataset whose bookmark is missing, names the runbook, and copies the others"):
        before = all_copies()
        newest = before["host-secrets"][-1]
        source.succeed(f"zfs destroy 'tank/cloud/host-secrets#{newest}'")

        run_badly()

        log = journal()
        assert (
            f"home-copy: tank/cloud/host-secrets has no bookmark for the receiver's newest copy, {newest};"
            " set the old copy aside as docs/runbooks/home-copy.md#set-an-incompatible-copy-aside says\n"
        ) in log, log
        after = all_copies()
        assert after["host-secrets"] == before["host-secrets"]
        assert [len(after[d]) - len(before[d]) for d in ["imp-db-backups", "rancher"]] == [1, 1], after


    with subtest("it starts a full copy again after a cut, once the old one is set aside"):
        old = copies("host-secrets")
        home.succeed("zfs rename bulk/geoffcloud/host-secrets bulk/geoffcloud/host-secrets-aside")

        cut_the_first_transfer()

        # nothing of the cut receive stays, or every later run would find a copy with no snapshot
        status, output = home.execute("zfs list bulk/geoffcloud/host-secrets 2>&1")
        assert (status, output) == (1, "cannot open 'bulk/geoffcloud/host-secrets': dataset does not exist\n"), output
        run_well()
        assert len(copies("host-secrets")) == 1
        assert copies("host-secrets-aside") == old


    with subtest("it carries a changed wrapping key to every copy with the next run"):
        new_key = key[::-1]
        source.succeed(f"printf '%s' {new_key} > /var/lib/zfs-keys/tank.key.new")
        source.succeed("zfs change-key -o keylocation=file:///var/lib/zfs-keys/tank.key.new tank/cloud")
        home.succeed(f"printf '%s' {key} > /run/old.key && printf '%s' {new_key} > /run/new.key")

        run_well()

        for dataset in datasets:
            home.succeed(f"zfs load-key -n -L file:///run/new.key bulk/geoffcloud/{dataset}")
            status, output = home.execute(f"zfs load-key -n -L file:///run/old.key bulk/geoffcloud/{dataset} 2>&1")
            assert status != 0 and "Incorrect key provided" in output, f"{status}: {output}"
        # the copy set aside before the change still takes the old key
        home.succeed("zfs load-key -n -L file:///run/old.key bulk/geoffcloud/host-secrets-aside")
        assert lines(home, "zfs get -H -o value keystatus bulk/geoffcloud/rancher") == ["unavailable"]
        home.succeed("rm /run/old.key /run/new.key")


    with subtest("it reports 0 for an unhealthy pool and for a missing one"):
        home.succeed("truncate -s 256M /var/fast.img && zpool create -O primarycache=metadata fast /var/fast.img")
        run_well()
        assert pool_health() == {"bulk": 1, "fast": 1}

        # checksum errors on an online drive, injected on one file's reads
        home.succeed("dd if=/dev/urandom of=/fast/data bs=1M count=4 status=none && zpool sync fast")
        home.succeed("zinject -t data -e checksum -f 100 /fast/data")
        status, output = home.execute("cat /fast/data 2>&1 > /dev/null")
        assert (status, output) == (1, "cat: /fast/data: Input/output error\n"), f"{status}: {output}"
        assert home.succeed("zpool list -H -o health fast") == "ONLINE\n"
        run_well()
        assert pool_health() == {"bulk": 1, "fast": 0}

        # an injection holds its pool open
        home.succeed("zinject -c all && zpool destroy -f fast")
        run_well()
        assert pool_health() == {"bulk": 1, "fast": 0}


    with subtest("it copies the datasets when the database copy fails, exits non-zero and keeps the old timestamp"):
        before = all_copies()
        database_copied = metrics()["home_copy_database_last_success_timestamp_seconds"]
        source.succeed("touch /var/lib/fail-database-copy")

        run_badly()

        assert [len(copies(d)) - len(before[d]) for d in datasets] == [1, 1, 1]
        assert metrics()["home_copy_database_last_success_timestamp_seconds"] == database_copied
        source.succeed("rm /var/lib/fail-database-copy")


    with subtest("it keeps the newest 3 nightly database copies and every other label"):
        source.succeed("mkdir /root/imp-db-backups/imp-1.0.0-pre-1.1.0-20200101T000000 /root/imp-db-backups/nightly-before-20200101T000000")
        for _ in range(3):
            run_well()
        kept = lines(source, "ls /root/imp-db-backups")

        run_well()

        after = lines(source, "ls /root/imp-db-backups")
        others = ["imp-1.0.0-pre-1.1.0-20200101T000000", "nightly-before-20200101T000000"]
        nightly = [name for name in after if name not in others]
        assert [name for name in after if name in others] == others
        assert len(nightly) == 3 and nightly[:2] == [name for name in kept if name not in others][1:], after


    with subtest("it prunes no good database copy for the directories that failed ones leave"):
        def database_copies():
            """each nightly directory with whether its copy passed its check, oldest first"""
            names = lines(source, "ls /root/imp-db-backups")
            return [
                (name, source.execute(f"grep -qx 'integrity ok' /root/imp-db-backups/{name}/COPY-INFO")[0] == 0)
                for name in names
                if name.startswith("nightly-2")
            ]

        good = [name for name, passed in database_copies() if passed]
        source.succeed("touch /var/lib/fail-database-copy")
        for _ in range(3):
            run_badly()
        source.succeed("rm /var/lib/fail-database-copy")

        run_well()

        after = [name for name, passed in database_copies() if passed]
        assert after[:-1] == good[1:] and len(after) == 3, database_copies()

        # once 3 good copies are newer than the failed directories, those go too
        run_well()
        run_well()
        assert [passed for _, passed in database_copies()] == [True, True, True], database_copies()


    with subtest("it keeps the newest 60 bookmarks of each dataset, and every other one"):
        source.succeed("zfs snapshot tank/cloud/rancher@spare")
        source.succeed("zfs bookmark tank/cloud/rancher@spare 'tank/cloud/rancher#manual'")
        source.succeed(
            "for i in $(seq 100 165); do"
            " zfs bookmark tank/cloud/rancher@spare \"tank/cloud/rancher#home-copy-20000101T000$i\"Z || exit 1; done"
        )
        source.succeed("zfs destroy tank/cloud/rancher@spare")

        run_well()

        left = bookmarks("rancher")
        assert len([name for name in left if name.startswith("home-copy-")]) == 60, left
        assert "manual" in left and copies("rancher")[-1] in left, left


    with subtest("it keeps the newest 7 copies and every one under 30 days old, and leaves other snapshots alone"):
        home.succeed("zfs destroy -r bulk/geoffcloud")
        now = int(home.succeed("date +%s"))
        source.succeed(f"date -s @{now - 40 * 86400}")

        run_well()
        first_copy = copies("host-secrets")[0]
        run_well()
        # a snapshot under another name: renamed, because one taken on the copy now would be newer
        # than the last received, and no later increment would apply
        home.succeed(f"zfs rename bulk/geoffcloud/host-secrets@{first_copy} @manual")
        taken = [copies("host-secrets")[-1]]
        for _ in range(7):
            run_well()
            taken.append(copies("host-secrets")[-1])

        # every one is over 30 days old, so of these 8 only the newest 7 stay
        assert copies("host-secrets") == ["manual"] + taken[-7:], copies("host-secrets")

        source.succeed(f"date -s @{int(home.succeed('date +%s'))}")
        recent = []
        for _ in range(8):
            run_well()
            recent.append(copies("host-secrets")[-1])

        # 8 are under 30 days old, one more than the count keeps
        assert copies("host-secrets") == ["manual"] + recent, copies("host-secrets")
  '';
}
