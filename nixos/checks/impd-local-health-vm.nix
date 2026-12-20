# services.impd-local-health on a booted VM, inside the unit's own IP sandbox, against a stand-in
# impd behind a DNAT from host loopback to an address in Podman's subnet, as netavark publishes
# imp-host's 127.0.0.1:7070 on geoffcloud. The rewrite happens before systemd's egress filter,
# which checks/impd-local-health.nix cannot show, since it runs the probe outside the unit.
# It needs KVM: run `bun run test:nixos impd-local-health-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  lib = nixpkgs.lib;
  topology = import ../topology.nix;
  textfile = "${topology.nodeExporter.textfileDir}/impd_local_health.prom";
  port = toString topology.imp.apiPort;
  # an address in Podman's subnet, as imp-host's on its default network is: the bridge's own
  # stands in, so the check follows the topology
  impHostAddress = topology.podman.bridgeAddress;
  prefix = lib.last (lib.splitString "/" topology.podman.subnet);
  health = pkgs.writeTextDir "health" ''{"ready":true}'';
in
pkgs.testers.runNixOSTest {
  name = "impd-local-health-vm";
  nodes.machine = {
    imports = [ ../modules/impd-local-health.nix ];
    services.impd-local-health.enable = true;
    networking.nftables.enable = true;
    networking.nftables.tables.stub_netavark = {
      family = "ip";
      content = ''
        chain output {
          type nat hook output priority -100;
          ip daddr 127.0.0.1 tcp dport ${port} dnat to ${impHostAddress}:${port}
        }
      '';
    };
    systemd.network.netdevs."10-stub-imp-host".netdevConfig = {
      Name = "stub-imp-host";
      Kind = "dummy";
    };
    networking.useNetworkd = true;
    systemd.network.networks."10-stub-imp-host" = {
      matchConfig.Name = "stub-imp-host";
      address = [ "${impHostAddress}/${prefix}" ];
    };
    # the stand-in impd answers /health on imp-host's address alone, never on loopback
    systemd.services.stub-impd = {
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      serviceConfig.ExecStart = "${pkgs.python3}/bin/python3 -m http.server ${port} --bind ${impHostAddress} --directory ${health}";
    };
  };

  testScript = ''
    machine.wait_for_unit("multi-user.target", timeout=300)
    # the cases start each probe themselves, so a timed probe never lands between their steps
    machine.succeed("systemctl stop impd-local-health.timer")


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it reaches the stand-in impd on loopback only through the DNAT"):
        machine.wait_for_unit("stub-impd.service", timeout=60)
        machine.wait_until_succeeds("curl -sf http://127.0.0.1:${port}/health", timeout=60)


    with subtest("it reports impd up from inside its sandbox while impd answers on loopback"):
        machine.succeed("systemctl start impd-local-health.service")
        up = machine.succeed("sed -n 's/^impd_local_health_up //p' ${textfile}").strip()
        code = machine.succeed("sed -n 's/^impd_local_health_status_code //p' ${textfile}").strip()

        assert (up, code) == ("1", "200"), f"the probe wrote up {up!r} and status code {code!r}"


    with subtest("it reports impd down once impd stops answering"):
        machine.succeed("systemctl stop stub-impd.service")
        machine.succeed("systemctl start impd-local-health.service")
        up = machine.succeed("sed -n 's/^impd_local_health_up //p' ${textfile}").strip()
        code = machine.succeed("sed -n 's/^impd_local_health_status_code //p' ${textfile}").strip()

        assert (up, code) == ("0", "0"), f"the probe wrote up {up!r} and status code {code!r}"
  '';
}
