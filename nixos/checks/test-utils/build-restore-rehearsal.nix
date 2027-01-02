# The restore rehearsal's VM, for the checks of restore-impd-db, so each runs its
# subtests on the identical machine and reset: imp's own NixOS module (the flake's pinned imp
# input) runs imp-host under rootful Podman, on a real ZFS pool with the module's legacy dataset
# tank/imp, real generations in the system profile and a real switch-to-configuration. The images
# are pinned by tag and digest, as geoffcloud pins them, and the module pulls them from a registry
# inside the VM that answers for ghcr.io: an imp-host image of busybox that only sleeps
# (build-stub-imp-host-image.nix). Beside them, generations that are this VM's own
# specialisations, one of them an imp-host that runs under Docker, as imp before 6.0.0 ran it.
#
# Given a name and a function from the two images (image28 and image29, each { layout, ref,
# digestRef }) and memoryTables, the SQL that makes the tables of a database with no imp, to the
# subtests' script, it returns the NixOS test. One VM boots once. Its script runs the three boot
# subtests first, then defines setup_test(), which returns the VM to the same boot state before
# each subtest: the 0.29.0 system running, its image pulled fresh, an empty tank/imp mounted
# nowhere, generations 1 to 3, and nothing an earlier subtest left. The given subtests follow,
# each calling setup_test() first. It needs KVM, and the checks it builds read
# scripts/src/test-utils/shell beside nixos/, so they build only from the repo root. The test
# utilities pass their own check (test-utils-check.nix) before the VM runs, and every check that
# uses this runs it on every build: its boot subtests are its tests, and impd-restore-reset.nix
# checks its reset.
{ nixpkgs, imp }:
{ name, subtests }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = pkgs.lib;
  # the two releases a restore moves between; each carries a digest read at build time, so the
  # subtests share them instead of writing the reference out
  image28 = import ./build-stub-imp-host-image.nix { inherit pkgs; } "0.28.0";
  image29 = import ./build-stub-imp-host-image.nix { inherit pkgs; } "0.29.0";
  testUtilsCheck = import ../test-utils-check.nix { inherit pkgs imp; };
  shellLib = import ./build-shell-lib-source.nix { inherit lib; };
  impdDbTools = pkgs.callPackage ../../packages/impd-db-tools { };
  # the columns of impd's imps that restore-impd-db reads, and impd's table of holds with the indexes
  # that decide which second hold is refused (migration 084 of zgeoff/impz)
  memoryTables = "CREATE TABLE imps (id TEXT PRIMARY KEY, disk_bytes INTEGER, disk_grow_pending INTEGER); CREATE TABLE file_holds (artifact_id TEXT NOT NULL, holder TEXT NOT NULL, label TEXT); CREATE UNIQUE INDEX file_holds_label ON file_holds (holder, label) WHERE label IS NOT NULL; CREATE UNIQUE INDEX file_holds_unlabelled ON file_holds (holder, artifact_id) WHERE label IS NULL;";
in
pkgs.testers.runNixOSTest {
  inherit name;
  nodes.machine =
    { config, ... }:
    {
      imports = [ imp.nixosModules.imp ];
      networking.hostId = "5ca71846";
      # the rehearsal reaches only loopback, and dhcpcd crashing at times would start
      # systemd-coredump's slice in the middle of a switch
      networking.useDHCP = false;
      # imp-host's podman run passes --device /dev/kvm
      boot.kernelModules = [
        "kvm-amd"
        "kvm-intel"
      ];
      boot.zfs.forceImportRoot = false;
      virtualisation.emptyDiskImages = [ 1024 ];
      virtualisation.memorySize = 2048;
      # the subtests run copy-impd-db-host and restore-impd-db from PATH, as geoffcloud does, and
      # make their scenario databases with sqlite3
      environment.systemPackages = [
        pkgs.sqlite
        impdDbTools
      ];

      # the registry that answers for ghcr.io: plain HTTP on port 80, which Podman falls back to
      # for a registry that registries.conf lists as insecure
      networking.hosts."127.0.0.1" = [ "ghcr.io" ];
      virtualisation.containers.registries.insecure = [ "ghcr.io" ];
      services.dockerRegistry = {
        enable = true;
        listenAddress = "127.0.0.1";
        port = 80;
      };
      systemd.services.docker-registry.serviceConfig.AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
      # both images in it before the module's imp-host-image first pulls one
      systemd.services.rehearsal-registry-images = {
        requiredBy = [ "imp-host-image.service" ];
        before = [ "imp-host-image.service" ];
        requires = [ "docker-registry.service" ];
        after = [ "docker-registry.service" ];
        path = [
          pkgs.curl
          pkgs.skopeo
        ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
        };
        # docker-registry is Type=simple, so "after" orders on its start, not on its port: wait
        # until it answers before the first copy
        script = ''
          source ${shellLib}/wait-for.sh
          wait_for 30 "the registry" curl -sf -o /dev/null http://ghcr.io/v2/
          skopeo --insecure-policy copy --preserve-digests --dest-tls-verify=false \
            oci:${image28.layout}:0.28.0 docker://ghcr.io/zgeoff/imp-host:0.28.0
          skopeo --insecure-policy copy --preserve-digests --dest-tls-verify=false \
            oci:${image29.layout}:0.29.0 docker://ghcr.io/zgeoff/imp-host:0.29.0
        '';
      };

      # the operator's pool, which imp's module expects and never creates: made once on the
      # empty disk, before the module makes its dataset
      systemd.services.rehearsal-pool = {
        requiredBy = [ "imp-zfs-dataset.service" ];
        before = [ "imp-zfs-dataset.service" ];
        path = [
          config.boot.zfs.package
          pkgs.kmod
        ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
        };
        # zpool create enables only the features that the module lists in sysfs, which it fills in
        # after /dev/zfs appears, so the module loads in full first
        script = ''
          modprobe zfs
          zpool list tank >/dev/null 2>&1 || zpool create -f tank /dev/vdb
        '';
      };
      services.imp = {
        enable = true;
        image = image29.ref;
        # rehearsal-pool makes and imports the pool
        zfs.importPool = false;
        zfs.arcMaxMiB = 64;
        ramBudgetMiB = 512;
      };
      specialisation.old.configuration.services.imp.image = lib.mkForce image28.ref;
      # a generation of imp before 6.0.0, whose imp-host runs the copy's image under Docker; only
      # read, never switched to
      specialisation.docker.configuration.systemd.services.imp-host.serviceConfig.ExecStart =
        lib.mkForce "/run/current-system/sw/bin/docker run --rm --name imp-host ${image29.ref}";
      # a switch that fails: a new unit fails to start during activation
      specialisation.broken.configuration = {
        services.imp.image = lib.mkForce image28.ref;
        systemd.services.fail-on-switch = {
          wantedBy = [ "multi-user.target" ];
          serviceConfig.Type = "oneshot";
          script = "exit 1";
        };
      };
    };

  testScript = ''
    # the shared test utilities pass their own tests before any subtest relies on them:
    # ${testUtilsCheck}
    machine.wait_for_unit("multi-user.target")


    # these two run before any setup_test(), which resets failed units
    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it boots with no unit failed"):
        failed = machine.succeed("systemctl list-units --failed --plain --no-legend")

        assert failed == "", f"units failed at boot: {failed}"


    with subtest("it runs imp-host with the memlock limit of imp's own run arguments"):
        machine.wait_until_succeeds("podman inspect -f '{{.State.Pid}}' imp-host | grep -qvx 0", timeout=120)
        pid = machine.succeed("podman inspect -f '{{.State.Pid}}' imp-host").strip()
        limit = machine.succeed(f"grep '^Max locked memory' /proc/{pid}/limits").split()[3:5]

        assert limit == ["2147483648", "2147483648"], f"imp-host's memlock limit is {limit}"


    def setup_test():
        """Returns the VM to its boot state, with nothing of an earlier subtest left: the 0.29.0
        system running with imp-host up on its freshly pulled image, an empty tank/imp mounted
        nowhere, and the generations 1 (0.28.0), 2 (0.28.0, a switch that fails) and 3 (0.29.0,
        running). Returns the three systems' store paths as handles, as a temporary directory's
        path would be; which generation a restore goes to stays in each subtest's body."""
        base_path = machine.succeed("readlink -f /run/booted-system").strip()
        # what a subtest can leave: a holder keeping a mount busy, tank/imp or a copy mounted,
        # the seccomp profile covered, a broken Podman config
        # tail returns once the holder has exited, so its mount is no longer busy
        machine.succeed("if [ -f /tmp/holder.pid ]; then holder=$(cat /tmp/holder.pid); kill \"$holder\" || true; tail --pid=\"$holder\" -s 0.1 -f /dev/null; rm /tmp/holder.pid; fi")
        # findmnt and grep exit 1 when they find nothing
        machine.succeed("{ findmnt -rn -S tank/imp -o TARGET || true; } | xargs -r -n1 umount")
        machine.succeed("{ findmnt -rn -o TARGET | grep '^/root/imp-db-backups/' || true; } | sort -r | xargs -r -n1 umount")
        machine.succeed(f"for seccomp in $(grep -o 'seccomp=/nix/store/[^ ]*' {base_path}/etc/systemd/system/imp-host.service | cut -d= -f2 | tr -d \"'\"); do if mountpoint -q \"$seccomp\"; then umount \"$seccomp\"; fi; done")
        machine.succeed("rm -f /tmp/broken-seccomp.json /tmp/broken-containers.conf")
        machine.succeed("find /run -maxdepth 1 -name 'impd-restore.*' -exec rmdir {} +")
        machine.succeed("systemctl reset-failed")
        machine.succeed(f"nix-env -p /nix/var/nix/profiles/system --set {base_path}")
        machine.succeed(f"{base_path}/bin/switch-to-configuration test")
        machine.succeed("systemctl stop imp-host")
        machine.succeed("systemctl reset-failed")
        machine.succeed("podman ps -aq | xargs -r podman rm -f")
        # every image is an imp-host one: Podman names one pulled by tag and digest by its digest
        # alone, and only imp-host's images are ever pulled here
        machine.succeed("podman images -aq | sort -u | xargs -r podman rmi -f")
        images = machine.succeed("podman images -aq")
        assert images == "", f"images are left: {images}"
        machine.succeed("rm -rf /root/imp-db-backups /tmp/restore.err /tmp/sleep.log /tmp/impd-db-seed /tmp/copy.err")

        # an earlier reset that stopped after this destroy left no tank/imp
        machine.succeed("if zfs list -H -o name tank/imp >/dev/null 2>&1; then zfs destroy -r tank/imp; fi")
        # imp's module makes the dataset again
        machine.succeed("systemctl restart imp-zfs-dataset")
        mountpoint = machine.succeed("zfs get -H -o value mountpoint tank/imp").strip()
        assert mountpoint == "legacy", f"tank/imp has mountpoint {mountpoint!r}"

        machine.succeed("rm -f /nix/var/nix/profiles/system /nix/var/nix/profiles/system-*-link")
        machine.succeed(f"nix-env -p /nix/var/nix/profiles/system --set $(readlink -f {base_path}/specialisation/old)")
        machine.succeed(f"nix-env -p /nix/var/nix/profiles/system --set $(readlink -f {base_path}/specialisation/broken)")
        machine.succeed(f"nix-env -p /nix/var/nix/profiles/system --set {base_path}")
        links = machine.succeed("ls -1 /nix/var/nix/profiles | grep -E '^system-[0-9]+-link$'").split()
        assert links == ["system-1-link", "system-2-link", "system-3-link"], f"the generations are {links}"

        machine.succeed("systemctl start imp-host")
        # Podman names the image by its digest alone, without the tag the unit pins
        machine.wait_until_succeeds(
            "test \"$(podman inspect imp-host --format '{{.Config.Image}}')\" = ${image29.digestRef}"
        )
        return {
            "base_path": base_path,
            "old_path": machine.succeed("readlink -f /nix/var/nix/profiles/system-1-link").strip(),
            "broken_path": machine.succeed("readlink -f /nix/var/nix/profiles/system-2-link").strip(),
        }


    # The helpers below write a subtest's scenario data, from the values the subtest passes, or
    # check what it leaves unchanged. Each subtest that uses them asserts what they wrote.


    def write_dataset(migrations, marker, secret):
        """Writes tank/imp as a running imp leaves it: db/imp.sqlite in WAL mode, its -shm and
        -wal kept, holding a kysely_migration row for each of <migrations>, a marker table
        with <marker> and the tables of an impd with no imp, and secrets/glm holding <secret>
        and a newline. Returns the sha256sum lines of the three database files, which
        read_database_sums() reads again."""
        rows = ",".join(f"('{name}','t')" for name in migrations)
        machine.succeed("mkdir -p /mnt/imp && mount -t zfs tank/imp /mnt/imp")
        machine.succeed("install -d -m 0700 /mnt/imp/db")
        machine.succeed("install -d -m 0700 /mnt/imp/secrets")
        machine.succeed(f"printf '%s\\n' '{secret}' > /mnt/imp/secrets/glm && chmod 0600 /mnt/imp/secrets/glm")
        machine.succeed(
            f"sqlite3 /mnt/imp/db/imp.sqlite 'PRAGMA journal_mode=WAL;' '.dbconfig no_ckpt_on_close on' 'CREATE TABLE kysely_migration (name TEXT PRIMARY KEY, timestamp TEXT);' \"INSERT INTO kysely_migration VALUES {rows};\" 'CREATE TABLE marker (v TEXT);' '${memoryTables}' \"INSERT INTO marker VALUES ('{marker}');\""
        )
        db_sums = machine.succeed("cd /mnt/imp/db && sha256sum imp.sqlite imp.sqlite-shm imp.sqlite-wal")
        machine.succeed("umount /mnt/imp")
        return db_sums


    def write_empty_memories(copy):
        """Adds the tables of an impd with no imp to the database of root's copy <copy>."""
        machine.succeed(f"sqlite3 ~/imp-db-backups/{copy}/imp.sqlite '${memoryTables}'")


    def write_copy(copy, migrations, marker, image):
        """Writes the copy directory <copy> as copy-impd-db-host leaves it: imp.sqlite holding a
        kysely_migration row for each of <migrations>, a marker table with <marker> and the
        tables of an impd with no imp, and a COPY-INFO of an intact copy from imp 0.28.0 that
        names the newest of <migrations> and <image>."""
        rows = ",".join(f"('{name}','t')" for name in migrations)
        machine.succeed(f"install -d -m 0700 {copy}")
        machine.succeed(
            f"sqlite3 {copy}/imp.sqlite 'CREATE TABLE kysely_migration (name TEXT PRIMARY KEY, timestamp TEXT);' \"INSERT INTO kysely_migration VALUES {rows};\" 'CREATE TABLE marker (v TEXT);' '${memoryTables}' \"INSERT INTO marker VALUES ('{marker}');\""
        )
        machine.succeed(
            f"printf '%s\\n' 'path /var/lib/imp/db/imp.sqlite' \"sizeBytes $(stat -c %s {copy}/imp.sqlite)\" 'lastMigration {migrations[-1]}' 'impVersion 0.28.0' 'createdAt 2026-10-04T00:00:00.000Z' 'integrity ok' 'image {image}' > {copy}/COPY-INFO"
        )


    def read_database_sums():
        """Returns the sha256sum lines of tank/imp's three database files, as write_dataset()
        returns them, mounting tank/imp only while it reads them."""
        machine.succeed("mount -t zfs tank/imp /mnt/imp")
        sums = machine.succeed("cd /mnt/imp/db && sha256sum imp.sqlite imp.sqlite-shm imp.sqlite-wal")
        machine.succeed("umount /mnt/imp")
        return sums


    def assert_generations_unchanged(current_path):
        """Asserts that the running system is <current_path> and that the system profile still
        holds the generations 1 to 3 that setup_test() made, with generation 3 current."""
        current = machine.succeed("readlink -f /run/current-system").strip()
        assert current == current_path, f"the system is {current}"
        profile = machine.succeed("readlink /nix/var/nix/profiles/system").strip()
        assert profile == "system-3-link", f"the system profile is {profile}"
        links = machine.succeed("ls -1 /nix/var/nix/profiles | grep -E '^system-[0-9]+-link$'").split()
        assert links == ["system-1-link", "system-2-link", "system-3-link"], f"the generations are {links}"


  ''
  + subtests { inherit image28 image29 memoryTables; };
}
