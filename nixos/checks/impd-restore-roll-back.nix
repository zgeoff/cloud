# A failed switch's rollback of impd's database, in a NixOS VM: the host's own rollback
# (scripts/host/activate-system.sh --roll-back) between two real generations, with the failed
# system's restore-impd-db on a real ZFS dataset. The machine, its reset and its boot subtests are
# test-utils/build-restore-rehearsal.nix's. The failed system runs imp-host 0.29.0 and the one before
# it 0.28.0. Both images are busybox, so nothing here is impd's own: each subtest writes the
# databases that the two versions would leave, and reads the one the older imp-host starts on. It
# needs KVM, and it reads scripts/ beside nixos/, so it builds only from the repo root: run
# `bun run test:nixos impd-restore-roll-back`.
{ nixpkgs, imp }:
import ./test-utils/build-restore-rehearsal.nix { inherit nixpkgs imp; } {
  name = "impd-restore-roll-back-rehearsal";
  subtests =
    { image28, ... }:
    ''
      def write_memories(database, memories):
          """Adds impd's tables of imps and sleep memories to <database>, with an imp and its 'sleep'
          tag for each (name, artifact, disk size) in <memories>."""
          tables = "CREATE TABLE imps (id TEXT PRIMARY KEY, disk_bytes INTEGER, disk_grow_pending INTEGER); CREATE TABLE artifact_tags (scope TEXT, name TEXT, artifact_id TEXT, PRIMARY KEY (scope, name)); CREATE TABLE artifact_holders (artifact_id TEXT, holder TEXT, PRIMARY KEY (artifact_id, holder));"
          rows = "".join(f"INSERT INTO imps VALUES ('{name}', {size}, 0); INSERT INTO artifact_tags VALUES ('imp:{name}', 'sleep', '{artifact}');" for name, artifact, size in memories)
          machine.succeed(f"sqlite3 {database} \"{tables}{rows}\"")


      def write_newer_memories(memories):
          """write_memories() on tank/imp's database, which it mounts for it."""
          machine.succeed("mount -t zfs tank/imp /mnt/imp")
          write_memories("/mnt/imp/db/imp.sqlite", memories)
          machine.succeed("umount /mnt/imp")


      def roll_back(ctx, copy):
          """Rolls the host back from the running 0.29.0 system to the 0.28.0 one, as a switch that
          recorded both does, and returns the status and the output. <copy> is the copy's directory,
          or an empty string for a switch that took none."""
          machine.succeed("mkdir -p /var/lib/host-build-lag")
          machine.succeed(f"echo 'aaaa {ctx['old_path']}' > /var/lib/host-build-lag/previous")
          if copy:
              machine.succeed(f"echo {copy} > /var/lib/host-build-lag/impd-copy")
          else:
              machine.succeed("rm -f /var/lib/host-build-lag/impd-copy")
          machine.succeed(f"printf '%s\n' 'aaaa {ctx['old_path']}' 'bbbb {ctx['base_path']}' > /var/lib/host-build-lag/switches")
          return machine.execute(f"bash ${../../scripts/host/activate-system.sh} --roll-back {ctx['base_path']} bbbb 2>&1")


      def assert_rolled_back(ctx):
          """Asserts that the host runs the 0.28.0 system and its imp-host, which nothing but the
          switch back started."""
          current = machine.succeed("readlink -f /run/current-system").strip()
          assert current == ctx["old_path"], f"the system is {current}"
          machine.wait_until_succeeds(
              "test \"$(podman inspect imp-host --format '{{.Config.Image}}')\" = ${image28.digestRef}", timeout=60
          )


      def read_database(query):
          """Returns the lines of <query> on tank/imp's database, read from a copy of it."""
          machine.succeed("rm -rf /tmp/read && mkdir /tmp/read && mount -t zfs tank/imp /mnt/imp && cp /mnt/imp/db/imp.sqlite* /tmp/read/ && umount /mnt/imp")
          return machine.succeed(f"sqlite3 /tmp/read/imp.sqlite \"{query}\"").splitlines()


      with subtest("it puts the copy back before the older imp-host starts, keeps the newer database, and marks only the memories used since the copy"):
          ctx = setup_test()
          write_dataset(["0001_init", "053_add_artifacts", "080_newer"], "newer", "dummy-secret-value")
          write_newer_memories([("kept", "slp-kept", 1), ("again", "slp-again-newer", 1), ("grown", "slp-grown", 2)])
          newer_sum = machine.succeed("mount -t zfs tank/imp /mnt/imp && sha256sum < /mnt/imp/db/imp.sqlite && umount /mnt/imp")
          copy = "/root/imp-db-backups/pre-bbbb-20261224T093000"
          write_copy(copy, ["0001_init", "053_add_artifacts"], "older", "${image28.digestRef}")
          write_memories(f"{copy}/imp.sqlite", [("kept", "slp-kept", 1), ("again", "slp-again-older", 1), ("grown", "slp-grown", 1), ("used", "slp-used", 1)])
          copy_sum = machine.succeed(f"sha256sum {copy}/imp.sqlite")

          status, out = roll_back(ctx, copy)

          assert status == 0, f"exit {status}: {out}"
          assert "imps that lose the memory they slept with, and boot from their disks: 3\n" in out, out
          assert_rolled_back(ctx)
          marker = read_database("SELECT v FROM marker")
          assert marker == ["older"], f"the database is {marker}"
          tags = read_database("SELECT scope, artifact_id FROM artifact_tags")
          assert tags == ["imp:kept|slp-kept"], f"the memories that can still wake are {tags}"
          holders = read_database("SELECT holder, artifact_id FROM artifact_holders ORDER BY holder")
          assert holders == ["imp:again|slp-again-older", "imp:grown|slp-grown", "imp:used|slp-used"], f"the used memories are {holders}"
          saved_sum = machine.succeed("sha256sum < $(ls -d /root/imp-db-backups/pre-restore-*)/imp.sqlite")
          assert saved_sum == newer_sum, "the newer database was not kept"
          saved_secret = machine.succeed("cat $(ls -d /root/imp-db-backups/pre-restore-*)/secrets/glm")
          assert saved_secret == "dummy-secret-value\n", f"the saved secret reads {saved_secret!r}"
          copy_after = machine.succeed(f"sha256sum {copy}/imp.sqlite")
          assert copy_after == copy_sum, "the copy itself changed"
          leftovers = machine.succeed("find /root/imp-db-backups -maxdepth 1 -name '.read.*'; find /run -maxdepth 1 -name 'impd-restore.*'")
          assert leftovers == "", f"the script left {leftovers}"


      with subtest("it keeps the memory of an imp that slept through impd 9, and marks those of the imps that impd 9 woke or booted"):
          ctx = setup_test()
          write_dataset(["0001_init", "053_add_artifacts", "084_label_file_holds", "103_drop_artifact_views"], "newer", "dummy-secret-value")
          # impd 9 holds a sleeping imp's memory under the label 'sleep'. A wake leaves only the
          # unlabelled hold of the guest that runs from it, and a boot leaves neither.
          tables = "CREATE TABLE imps (id TEXT PRIMARY KEY, disk_bytes INTEGER, disk_grow_pending INTEGER); CREATE TABLE file_holds (artifact_id TEXT NOT NULL, holder TEXT NOT NULL, label TEXT);"
          rows = "INSERT INTO imps VALUES ('kept', 1, 0), ('woken', 1, 0), ('booted', 1, 0); INSERT INTO file_holds VALUES ('slp-kept', 'imp:kept', 'sleep'), ('slp-woken', 'imp:woken', NULL);"
          machine.succeed(f"mount -t zfs tank/imp /mnt/imp && sqlite3 /mnt/imp/db/imp.sqlite \"{tables}{rows}\" && umount /mnt/imp")
          newer_sum = machine.succeed("mount -t zfs tank/imp /mnt/imp && sha256sum < /mnt/imp/db/imp.sqlite && umount /mnt/imp")
          copy = "/tmp/impd-db-seed/pre-bbbb-20261224T093000"
          write_copy(copy, ["0001_init", "053_add_artifacts"], "older", "${image28.digestRef}")
          write_memories(f"{copy}/imp.sqlite", [("kept", "slp-kept", 1), ("woken", "slp-woken", 1), ("booted", "slp-booted", 1)])
          copy_sum = machine.succeed(f"sha256sum {copy}/imp.sqlite")

          status, out = roll_back(ctx, copy)

          assert status == 0, f"exit {status}: {out}"
          assert "imps that lose the memory they slept with, and boot from their disks: 2" in out.splitlines(), out
          assert_rolled_back(ctx)
          marker = read_database("SELECT v FROM marker")
          assert marker == ["older"], f"the database is {marker}"
          tags = read_database("SELECT scope, artifact_id FROM artifact_tags")
          assert tags == ["imp:kept|slp-kept"], f"the memories that can still wake are {tags}"
          holders = read_database("SELECT holder, artifact_id FROM artifact_holders ORDER BY holder")
          assert holders == ["imp:booted|slp-booted", "imp:woken|slp-woken"], f"the used memories are {holders}"
          saved = [line.removeprefix("saved: ") for line in out.splitlines() if line.startswith("saved: ")]
          assert len(saved) == 1, out
          saved_sum = machine.succeed(f"sha256sum < {saved[0]}/imp.sqlite")
          assert saved_sum == newer_sum, "the newer database was not kept"
          saved_secret = machine.succeed(f"cat {saved[0]}/secrets/glm")
          assert saved_secret == "dummy-secret-value\n", f"the saved secret reads {saved_secret!r}"
          copy_after = machine.succeed(f"sha256sum {copy}/imp.sqlite")
          assert copy_after == copy_sum, "the copy itself changed"


      with subtest("it puts the copy back when the newer imp-host migrated only its operations, and ends the operations that were open at the copy"):
          ctx = setup_test()
          write_dataset(["0001_init"], "newer", "dummy-secret-value")
          copy = "/root/imp-db-backups/pre-bbbb-20261224T093000"
          write_copy(copy, ["0001_init"], "older", "${image28.digestRef}")
          durable = "CREATE TABLE kysely_migration_durable (name TEXT PRIMARY KEY, timestamp TEXT); INSERT INTO kysely_migration_durable VALUES ('durable_002_create_operations', 't');"
          operations = "CREATE TABLE operations (id TEXT PRIMARY KEY, state TEXT, error_code TEXT, error_message TEXT, ended_at INTEGER); INSERT INTO operations VALUES ('op-done', 'succeeded', NULL, NULL, 1), ('op-queued', 'queued', NULL, NULL, NULL), ('op-running', 'running', NULL, NULL, NULL);"
          machine.succeed(f"sqlite3 {copy}/imp.sqlite \"{durable}{operations}\"")
          machine.succeed(f"mount -t zfs tank/imp /mnt/imp && sqlite3 /mnt/imp/db/imp.sqlite \"{durable}INSERT INTO kysely_migration_durable VALUES ('durable_004_newer', 't');\" && umount /mnt/imp")

          status, out = roll_back(ctx, copy)

          assert status == 0, f"exit {status}: {out}"
          assert "operations that were open at the copy, and are now failed: 2\n" in out, out
          assert_rolled_back(ctx)
          marker = read_database("SELECT v FROM marker")
          assert marker == ["older"], f"the database is {marker}"
          states = read_database("SELECT id, state, error_code, ended_at > 1 FROM operations ORDER BY id")
          assert states == ["op-done|succeeded||0", "op-queued|failed|DATABASE_PUT_BACK|1", "op-running|failed|DATABASE_PUT_BACK|1"], f"the operations are {states}"


      with subtest("it leaves a database that the newer imp-host did not migrate"):
          ctx = setup_test()
          write_dataset(["0001_init", "0002_tokens"], "newer", "dummy-secret-value")
          write_copy("/root/imp-db-backups/pre-bbbb-20261224T093000", ["0001_init", "0002_tokens"], "older", "${image28.digestRef}")

          status, out = roll_back(ctx, "/root/imp-db-backups/pre-bbbb-20261224T093000")

          assert status == 0, f"exit {status}: {out}"
          assert_rolled_back(ctx)
          marker = read_database("SELECT v FROM marker")
          assert marker == ["newer"], f"the database is {marker}"
          backups = machine.succeed("ls -A /root/imp-db-backups").split()
          assert backups == ["pre-bbbb-20261224T093000"], f"the backups are {backups}"


      with subtest("it leaves the database alone when the failed switch took no copy, whatever older copies there are"):
          ctx = setup_test()
          db_sums = write_dataset(["0001_init", "0002_tokens"], "newer", "dummy-secret-value")
          write_copy("/root/imp-db-backups/pre-bbbb-20261224T083000", ["0001_init"], "older", "${image28.digestRef}")

          status, out = roll_back(ctx, "")

          assert status == 0, f"exit {status}: {out}"
          assert "== check the copy" not in out, out
          assert_rolled_back(ctx)
          sums = read_database_sums()
          assert sums == db_sums, f"the database changed: {sums}"


      with subtest("it marks every memory of the copy when it cannot read the newer database"):
          ctx = setup_test()
          write_dataset(["0001_init", "053_add_artifacts", "080_newer"], "newer", "dummy-secret-value")
          machine.succeed("mount -t zfs tank/imp /mnt/imp && rm /mnt/imp/db/imp.sqlite-wal /mnt/imp/db/imp.sqlite-shm && printf 'no database, only text that sqlite3 refuses\n' > /mnt/imp/db/imp.sqlite && umount /mnt/imp")
          copy = "/root/imp-db-backups/pre-bbbb-20261224T093000"
          write_copy(copy, ["0001_init", "053_add_artifacts"], "older", "${image28.digestRef}")
          write_memories(f"{copy}/imp.sqlite", [("kept", "slp-kept", 1)])

          status, out = roll_back(ctx, copy)

          assert status == 0, f"exit {status}: {out}"
          assert "sqlite3 finds the database damaged, so the copy replaces it\n" in out, out
          assert "cannot read which memories the replaced database left unused, so every memory of the copy counts as used" in out.splitlines(), out
          assert_rolled_back(ctx)
          marker = read_database("SELECT v FROM marker")
          assert marker == ["older"], f"the database is {marker}"
          tags = read_database("SELECT scope, artifact_id FROM artifact_tags")
          assert tags == [], f"the memories that can still wake are {tags}"


      with subtest("it leaves a newer database whose migrations it cannot find, and still switches back"):
          ctx = setup_test()
          write_dataset(["0001_init"], "newer", "dummy-secret-value")
          machine.succeed("mount -t zfs tank/imp /mnt/imp && sqlite3 /mnt/imp/db/imp.sqlite 'DROP TABLE kysely_migration' && umount /mnt/imp")
          copy = "/root/imp-db-backups/pre-bbbb-20261224T093000"
          write_copy(copy, ["0001_init"], "older", "${image28.digestRef}")

          status, out = roll_back(ctx, copy)

          assert status == 0, f"exit {status}: {out}"
          assert "restore-impd-db: cannot read the database's migrations: " in out, out
          assert_rolled_back(ctx)
          marker = read_database("SELECT v FROM marker")
          assert marker == ["newer"], f"the database is {marker}"


      with subtest("it changes no database, says so and still switches back when it cannot read the copy's memories"):
          ctx = setup_test()
          db_sums = write_dataset(["0001_init", "053_add_artifacts", "080_newer"], "newer", "dummy-secret-value")
          write_copy("/root/imp-db-backups/pre-bbbb-20261224T093000", ["0001_init", "053_add_artifacts"], "older", "${image28.digestRef}")

          status, out = roll_back(ctx, "/root/imp-db-backups/pre-bbbb-20261224T093000")

          assert status == 0, f"exit {status}: {out}"
          assert "restore-impd-db: the original database is saved in " in out, out
          assert "impd's database was not put back, so the older impd may stay down; put it back by hand (docs/runbooks/restore-geoff-cloud.md)\n" in out, out
          assert_rolled_back(ctx)
          sums = read_database_sums()
          assert sums == db_sums, f"the database changed: {sums}"
          machine.succeed("rm -rf /tmp/read")
    '';
}
