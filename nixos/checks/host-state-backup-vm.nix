# services.host-state-backup on a booted VM, its unit run as the host runs it, with a local restic
# repository in place of R2. Three databases belong to three users and start in the states a
# service leaves them: one with a writer that inserts while the backup runs, one closed, with no
# -wal or -shm file, and one whose writer was killed, so both files are left. A stand-in sqlite3
# runs the real one and, while the backup holds a database open in its read transaction, records the
# owner and mode of its files. On the live database it then holds the copy until the test has seen
# the writer insert again. The subtests are one journey and run in
# order: no secrets yet, a backup, a restore, and a run that finds a database gone.
# It needs KVM: run `bun run test:nixos host-state-backup-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  secrets = "/var/lib/secrets";
  live = "/var/lib/live/live.db";
  idle = "/var/lib/idle/idle.db";
  killed = "/var/lib/volumes/pvc-1_apps_killed/killed.db";
  sqlite = "${pkgs.sqlite}/bin/sqlite3";

  # what root's sqlite3 sees while it holds a database open for the copy. The test makes the fifo at
  # release, and the live database's copy waits there until the test writes to it
  held = "/var/lib/held";
  release = "/var/lib/release";
  observe = pkgs.writeShellScript "observe" ''
    stat -c '%n %U:%G %a' "$1" "$1-wal" "$1-shm" >> /var/lib/observed
    stat -c '%n %U:%G %a' /run/restic-backups-host-state >> /var/lib/observed
    if [ "$1" = ${live} ] && [ -p ${release} ]; then
      touch ${held}
      read -r _ < ${release}
    fi
  '';
  # runs the observer before the backup, inside the read transaction that the script opened
  observingSqlite = pkgs.writeShellScriptBin "sqlite3" ''
    args=()
    for arg in "$@"; do
      case "$arg" in
        .backup*) args+=(".shell ${observe} $2") ;;
      esac
      args+=("$arg")
    done
    exec ${sqlite} "''${args[@]}"
  '';

  # write.py <database> live|idle|killed
  writer = pkgs.writeText "write.py" ''
    import os, signal, sqlite3, sys, time

    path, mode = sys.argv[1], sys.argv[2]
    open(path, "a").close()
    os.chmod(path, 0o640)
    db = sqlite3.connect(path, timeout=10, isolation_level=None)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    db.execute("CREATE TABLE IF NOT EXISTS t(x)")
    for _ in range(100):
        db.execute("INSERT INTO t VALUES (randomblob(1000))")
    while mode == "live":
        db.execute("INSERT INTO t VALUES (randomblob(1000))")
        time.sleep(0.02)
    if mode == "killed":
        os.kill(os.getpid(), signal.SIGKILL)
    db.close()
  '';
  write = "${pkgs.python3}/bin/python3 ${writer}";
  users = [
    "live"
    "idle"
    "killed"
  ];
in
pkgs.testers.runNixOSTest {
  name = "host-state-backup";
  nodes.machine = {
    imports = [ ../modules/host-state-backup.nix ];
    networking.useDHCP = false;
    virtualisation.memorySize = 1024;

    users.users = pkgs.lib.genAttrs users (user: {
      isSystemUser = true;
      group = user;
    });
    users.groups = pkgs.lib.genAttrs users (_: { });
    systemd.tmpfiles.rules = [
      "d /var/lib/live 0700 live live -"
      "d /var/lib/idle 0700 idle idle -"
      "d /var/lib/volumes 0755 root root -"
      "d /var/lib/volumes/pvc-1_apps_killed 0700 killed killed -"
      "d /var/lib/settings 0700 root root -"
      "d /var/lib/node-exporter/textfile 0755 root root -"
    ];
    systemd.services.live-writer.serviceConfig = {
      User = "live";
      ExecStart = "${write} ${live} live";
    };

    services.host-state-backup = {
      enable = true;
      secretsDirectory = secrets;
      sqlitePackage = observingSqlite;
      databases = {
        inherit live idle;
        killed = "/var/lib/volumes/*_apps_killed/killed.db";
      };
      jsonDirectories.settings = "/var/lib/settings";
    };
  };

  testScript = ''
    unit = "restic-backups-host-state.service"
    metric = "/var/lib/node-exporter/textfile/host_state_backup.prom"


    def count(database):
        return int(machine.succeed(f"${sqlite} -cmd '.timeout 10000' {database} 'SELECT count(*) FROM t'"))


    def snapshots():
        return int(machine.succeed("restic-host-state snapshots --json | ${pkgs.jq}/bin/jq length"))


    machine.wait_for_unit("multi-user.target")


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it fires every night, the one on which daylight saving starts included"):
        calendar = machine.succeed("systemctl cat restic-backups-host-state.timer | sed -n 's/^OnCalendar=//p'").strip()

        nights = machine.succeed(
            "TZ=Australia/Melbourne systemd-analyze calendar --base-time='2027-10-01 14:00:00 UTC'"
            f" --iterations=3 '{calendar}' | sed -nE 's/^ *(Next elapse|Iteration #[0-9]+): //p'"
        ).splitlines()

        assert nights == [
            "Sat 2027-10-02 03:30:00 AEST",
            "Sun 2027-10-03 03:30:00 AEDT",
            "Mon 2027-10-04 03:30:00 AEDT",
        ], f"the timer fires at {nights}"


    with subtest("it skips the run while the secret files are not there"):
        machine.succeed(f"systemctl start {unit}")

        condition = machine.succeed(f"systemctl show -P ConditionResult {unit}").strip()
        assert condition == "no", f"the condition is {condition}"
        machine.fail(f"test -e {metric}")


    machine.succeed("install -d -m 0700 ${secrets}")
    machine.succeed("echo /var/lib/repository > ${secrets}/repository")
    machine.succeed("echo a-fixture-password > ${secrets}/password")
    machine.succeed("printf 'AWS_DEFAULT_REGION=auto\\n' > ${secrets}/env")
    machine.succeed("echo '{\"a\":1}' > /var/lib/settings/store.json")
    machine.succeed("runuser -u idle -- ${write} ${idle} idle")
    machine.execute("runuser -u killed -- ${write} ${killed} killed")
    machine.succeed("systemctl start live-writer.service")
    # sqlite3 makes a missing database, as root's, so it waits for the writer's
    machine.wait_until_succeeds("test -s ${live} && test \"$(${sqlite} -cmd '.timeout 10000' ${live} 'SELECT count(*) FROM t')\" -ge 100", timeout=60)


    with subtest("it backs up while a database is written, and leaves each file to its service"):
        closed = machine.succeed("ls /var/lib/idle").split()
        assert closed == ["idle.db"], f"the closed database holds {closed}"
        left = machine.succeed("ls /var/lib/volumes/pvc-1_apps_killed").split()
        assert left == ["killed.db", "killed.db-shm", "killed.db-wal"], f"the killed writer left {left}"

        machine.succeed("mkfifo ${release}")
        rows_before = count("${live}")
        started = int(machine.succeed("date +%s"))
        machine.succeed(f"systemctl start --no-block {unit}")
        machine.wait_for_file("${held}", timeout=60)
        rows_held = count("${live}")
        machine.wait_until_succeeds(f"test \"$(${sqlite} -cmd '.timeout 10000' ${live} 'SELECT count(*) FROM t')\" -gt {rows_held}", timeout=60)
        machine.succeed("echo > ${release}", timeout=60)
        machine.wait_until_succeeds(f"test \"$(systemctl show -P ActiveState {unit})\" = inactive", timeout=120)
        ended = int(machine.succeed("date +%s"))
        rows_after = count("${live}")
        machine.succeed("rm ${release}")
        result = machine.succeed(f"systemctl show -P Result {unit}").strip()
        assert result == "success", f"the run ended in {result}"

        observed = machine.succeed("cat /var/lib/observed").splitlines()
        expected = []
        for user, database in [("idle", "${idle}"), ("killed", "${killed}"), ("live", "${live}")]:
            expected += [f"{database}{suffix} {user}:{user} 640" for suffix in ["", "-wal", "-shm"]]
            expected.append("/run/restic-backups-host-state root:root 700")
        assert observed == expected, f"the backup saw {observed}"

        stamp = int(machine.succeed(f"sed -n 's/^host_state_backup_last_success_timestamp_seconds //p' {metric}"))
        assert started <= stamp <= ended, f"the success is at {stamp}"
        machine.fail("test -e /run/restic-backups-host-state")
        assert snapshots() == 1
        state = machine.succeed("systemctl is-active live-writer.service").strip()
        assert state == "active", f"the writer is {state}"
        machine.wait_until_succeeds(f"test \"$(${sqlite} -cmd '.timeout 10000' ${live} 'SELECT count(*) FROM t')\" -gt {rows_after}", timeout=60)
        for user, database in [("idle", "${idle}"), ("killed", "${killed}")]:
            owners = machine.succeed(f"stat -c '%U %a' {database}*").splitlines()
            assert set(owners) == {f"{user} 640"}, f"{database} is left as {owners}"
            machine.succeed(f"runuser -u {user} -- ${sqlite} {database} 'INSERT INTO t VALUES (1)'")


    with subtest("it restores databases that pass the integrity check, with the rows of the time of the backup"):
        machine.succeed("restic-host-state restore latest --target /run/restore")
        restored = "/run/restore/run/restic-backups-host-state/state"

        for name in ["live", "idle", "killed"]:
            check = machine.succeed(f"${sqlite} {restored}/{name}/{name}.db 'PRAGMA integrity_check'").strip()
            assert check == "ok", f"{name} is {check}"
        rows = count(f"{restored}/live/live.db")
        assert rows_before <= rows <= rows_held, f"{rows} rows restored, between {rows_before} and {rows_held}"
        assert count(f"{restored}/idle/idle.db") == 100
        assert count(f"{restored}/killed/killed.db") == 100
        assert machine.succeed(f"cat {restored}/settings/store.json") == '{"a":1}\n'


    with subtest("it fails the run on a database that is gone, and keeps the last success time"):
        recorded = machine.succeed(f"cat {metric}")
        machine.succeed("rm ${idle}")

        machine.fail(f"systemctl start {unit}")

        journal = machine.succeed(f"journalctl -u {unit} --no-pager -o cat")
        assert "host-state-backup: idle: no database at ${idle}" in journal, journal
        assert machine.succeed(f"cat {metric}") == recorded
        machine.fail("test -e /run/restic-backups-host-state")
        assert snapshots() == 1
  '';
}
