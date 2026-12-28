# services.switch-alert and services.prod-behind-main on a booted VM, inside each unit's own
# sandbox, with node-exporter's textfile folder owned by another account, as impd-health owns it on
# geoffcloud. Each unit stages its record in a folder only root can write and renames it in with a
# mv that never copies, so a record lands only when the staging folder and the textfile folder share
# the unit's one writable mount, which a bun test of the scripts cannot show. The switch case starts
# a failing activation as scripts/switch-geoffcloud.sh does, through the transient unit
# switch-geoffcloud and its OnFailure=, so the record names the failed invocation's own attempt.
# The lag case clones a local origin.
# It needs KVM: run `bun run test:nixos textfile-records-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  topology = import ../topology.nix;
  textfileDir = topology.nodeExporter.textfileDir;
  origin = "/var/lib/cloud-origin";

  # a system whose activation fails, as a failed switch-to-configuration does
  failingSystem = pkgs.runCommand "failing-system" { } ''
    mkdir -p $out/bin
    printf '#!${pkgs.runtimeShell}\nexit 1\n' > $out/bin/switch-to-configuration
    chmod +x $out/bin/switch-to-configuration
  '';
in
pkgs.testers.runNixOSTest {
  name = "textfile-records-vm";
  nodes.machine = {
    imports = [
      ../modules/switch-alert.nix
      ../modules/prod-behind-main.nix
    ];
    services.switch-alert.enable = true;
    services.prod-behind-main = {
      enable = true;
      repoURL = origin;
    };
    # another account owns the collector's folder, as impd-health does on geoffcloud
    systemd.tmpfiles.rules = [ "d ${textfileDir} 0755 nobody nogroup -" ];
    environment.systemPackages = [ pkgs.git ];
  };

  testScript = ''
    machine.wait_for_unit("multi-user.target", timeout=300)
    # the case starts the check itself, so a timed run never lands between its steps
    machine.succeed("systemctl stop prod-behind-main.timer")


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it records a failed activation's own attempt from inside the alert unit's sandbox"):
        status, _ = machine.execute(
            "systemd-run -E PATH --wait --quiet --collect --unit=switch-geoffcloud"
            " -p OnFailure=switch-geoffcloud-alert.service -E PROFILE=/var/lib/test-profile"
            " bash ${../../scripts/host/activate-system.sh} ${failingSystem} bbbb"
        )

        assert status != 0, "the failing activation passed"

        machine.wait_until_succeeds("test -f ${textfileDir}/host_switch_failure.prom", timeout=60)
        alert = machine.succeed("systemctl show -p Result --value switch-geoffcloud-alert").strip()
        started = machine.succeed("awk 'END { print $2 }' /var/lib/host-build-lag/attempts").strip()
        record = machine.succeed("tail -n 1 ${textfileDir}/host_switch_failure.prom").strip()
        staged = machine.succeed("ls -A ${dirOf textfileDir}/switch-alert").strip()

        assert (alert, record, staged) == (
            "success",
            f'host_switch_last_failure_timestamp_seconds{{commit="bbbb"}} {started}',
            "",
        ), f"the alert ended {alert!r}, recorded {record!r} and left {staged!r} staged"


    with subtest("it records the lag behind main from inside the check's sandbox"):
        machine.succeed(
            "git init -q -b main ${origin}"
            " && git -C ${origin} -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m applied"
            " && git -C ${origin} tag deployed/prod"
            " && mkdir ${origin}/infra && echo 1 > ${origin}/infra/index.ts && git -C ${origin} add -A"
            " && GIT_COMMITTER_DATE='@1700000000 +0000' git -C ${origin} -c user.name=t"
            " -c user.email=t@example.com commit -q -m unapplied"
        )
        machine.succeed("systemctl start prod-behind-main.service")
        unapplied = machine.succeed(
            "sed -n 's/^prod_unapplied_commit_timestamp_seconds //p' ${textfileDir}/prod_behind_main.prom"
        ).strip()
        staged = machine.succeed("ls -A ${dirOf textfileDir}/prod-behind-main").strip()

        assert (unapplied, staged) == ("1700000000", ""), f"the check recorded {unapplied!r} and left {staged!r} staged"
  '';
}
